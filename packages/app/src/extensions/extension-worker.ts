// Sandboxed Web Worker for one extension. The worker has no DOM access and
// removes direct network, storage and worker globals before extension code
// loads. All privileged work goes through narrow RPC calls to the host, which
// repeats permission, privacy and size checks.

import type {
  ExtensionCommandState,
  ExtensionManifest,
  ExtensionNetworkResponse,
  ExtensionRpcMethod,
  HostToWorkerMessage,
  WorkerToHostMessage,
} from './types';
import type {
  ExtensionActivate,
  ExtensionCommandHandler,
  ExtensionModule,
  QuadtonFetchResponse,
  QuadtonExtensionApi,
} from './api';
import { clampCommandState } from './policy';

interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
const rawPostMessage = scope.postMessage.bind(scope);
const rawAddEventListener = scope.addEventListener.bind(scope);

const BLOCKED_GLOBALS = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
  'Worker',
  'SharedWorker',
  'BroadcastChannel',
  'navigator',
  'postMessage',
  'addEventListener',
  'removeEventListener',
  'close',
];
for (const name of BLOCKED_GLOBALS) {
  try {
    Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
  } catch {
    try {
      (globalThis as unknown as Record<string, unknown>)[name] = undefined;
    } catch {
      // The nested API checks still deny direct access when a browser refuses the override.
    }
  }
}

let manifest: ExtensionManifest | null = null;
let initialized = false;
const commandHandlers = new Map<string, ExtensionCommandHandler>();
const pendingRpc = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
let rpcCounter = 0;

function post(message: WorkerToHostMessage): void {
  rawPostMessage(message);
}

function hasPermission(permission: ExtensionManifest['permissions'][number]): boolean {
  return manifest !== null && manifest.permissions.includes(permission);
}

function requirePermission(permission: ExtensionManifest['permissions'][number]): void {
  if (!hasPermission(permission)) {
    throw new Error(`Extension permission "${permission}" is required.`);
  }
}

function requireManifest(): ExtensionManifest {
  if (!manifest) throw new Error('The extension has not started.');
  return manifest;
}

function checkRpcError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message.slice(0, 240);
  return 'The host rejected the request.';
}

function callHost(method: ExtensionRpcMethod, args: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const requestId = ++rpcCounter;
    pendingRpc.set(requestId, { resolve, reject });
    post({ type: 'rpc', requestId, method, args });
  });
}

function createApi(): QuadtonExtensionApi {
  const active = requireManifest();
  return Object.freeze({
    manifest: Object.freeze({ id: active.id, name: active.name, version: active.version }),
    commands: Object.freeze({
      onCommand(commandId: string, handler: ExtensionCommandHandler): void {
        requirePermission('commands');
        const declared = active.commands.some((command) => command.id === commandId);
        if (!declared) throw new Error(`Command "${commandId}" is not declared in the manifest.`);
        if (typeof handler !== 'function') throw new Error('The command handler must be a function.');
        commandHandlers.set(commandId, handler);
      },
      setState(commandId: string, state: ExtensionCommandState): void {
        requirePermission('commands');
        if (!active.commands.some((command) => command.id === commandId)) {
          throw new Error(`Command "${commandId}" is not declared in the manifest.`);
        }
        post({ type: 'command-state', commandId, state: clampCommandState(state) });
      },
    }),
    contentStyles: Object.freeze({
      set(css: string): void {
        requirePermission('contentStyles');
        post({ type: 'styles', css: typeof css === 'string' ? css : '' });
      },
    }),
    storage: Object.freeze({
      async get(key: string): Promise<unknown> {
        requirePermission('storage');
        return callHost('storage.get', { key });
      },
      async set(key: string, value: unknown): Promise<void> {
        requirePermission('storage');
        await callHost('storage.set', { key, value });
      },
    }),
    network: Object.freeze({
      async fetch(url: string): Promise<QuadtonFetchResponse> {
        requirePermission('network');
        const response = (await callHost('network.fetch', { url: String(url) })) as ExtensionNetworkResponse;
        return {
          status: response.status,
          contentType: response.contentType,
          async text(): Promise<string> {
            return response.body;
          },
          async json(): Promise<unknown> {
            return JSON.parse(response.body) as unknown;
          },
        };
      },
    }),
    tabs: Object.freeze({
      async getActive(): Promise<{ url: string; title: string; isPrivate: boolean } | null> {
        requirePermission('tabs');
        return (await callHost('tabs.getActive', {})) as { url: string; title: string; isPrivate: boolean } | null;
      },
    }),
  });
}

async function loadExtensionModule(moduleKey?: string, moduleUrl?: string): Promise<ExtensionModule> {
  if (moduleKey === 'sample.reading-tint') {
    return (await import('./sample/extension')) as ExtensionModule;
  }
  if (moduleUrl) {
    return (await import(/* @vite-ignore */ moduleUrl)) as ExtensionModule;
  }
  throw new Error('The extension module is missing.');
}

async function handleInit(message: Extract<HostToWorkerMessage, { type: 'init' }>): Promise<void> {
  if (initialized) return;
  initialized = true;
  manifest = message.manifest;
  try {
    const module = await loadExtensionModule(message.moduleKey, message.moduleUrl);
    const activate: ExtensionActivate | undefined =
      typeof module.default === 'function' ? module.default : typeof module.activate === 'function' ? module.activate : undefined;
    if (!activate) throw new Error('The extension module must export an activate function.');
    await activate(createApi());
  } catch (error) {
    post({ type: 'error', message: checkRpcError(error) });
  }
  post({ type: 'ready', commands: manifest.commands.map((command) => command.id) });
}

async function handleRunCommand(message: Extract<HostToWorkerMessage, { type: 'run-command' }>): Promise<void> {
  try {
    requirePermission('commands');
    const handler = commandHandlers.get(message.commandId);
    if (!handler) throw new Error(`No handler is registered for command "${message.commandId}".`);
    await handler({ commandId: message.commandId });
    post({ type: 'command-done', requestId: message.requestId, ok: true });
  } catch (error) {
    post({ type: 'command-done', requestId: message.requestId, ok: false, error: checkRpcError(error) });
  }
}

rawAddEventListener('message', (event: MessageEvent) => {
  const message = event.data as HostToWorkerMessage | null;
  if (!message || typeof message !== 'object') return;
  if (message.type === 'init') {
    void handleInit(message);
  } else if (message.type === 'run-command') {
    void handleRunCommand(message);
  } else if (message.type === 'rpc-result') {
    const pending = pendingRpc.get(message.requestId);
    if (!pending) return;
    pendingRpc.delete(message.requestId);
    if (message.ok) pending.resolve(message.value);
    else pending.reject(new Error(message.error || 'The host rejected the request.'));
  }
});
