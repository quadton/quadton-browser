// ExtensionHost: loads extension manifests, creates one sandboxed Web Worker
// per extension and enforces permissions, storage limits, injected CSS limits
// and the privacy network policy on the main-thread side.

import type {
  ActiveTabInfo,
  ExtensionCommandEntry,
  ExtensionCommandState,
  ExtensionManifest,
  ExtensionPackage,
  HostToWorkerMessage,
  WorkerToHostMessage,
} from './types';
import { EXTENSION_LIMITS } from './types';
import { parseExtensionManifest } from './manifest';
import {
  clampCommandState,
  errorMessage,
  normalizeStorageKey,
  sanitizeExtensionCss,
  sanitizeStorageValue,
  validateExtensionNetworkUrl,
} from './policy';

export interface ExtensionWorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error', listener: (event: unknown) => void): void;
  terminate(): void;
}

export interface ExtensionStorageAdapter {
  read(extensionId: string, key: string): unknown;
  write(extensionId: string, key: string, value: unknown): boolean;
}

export interface ExtensionHostOptions {
  createWorker: () => ExtensionWorkerLike;
  storage: ExtensionStorageAdapter;
  /** Must route through the browser privacy proxy (/api/proxy). */
  fetchPublic: (url: string) => Promise<Response>;
  getActiveTab: () => ActiveTabInfo | null;
  onChanged?: () => void;
  onNotice?: (message: string) => void;
}

interface Runtime {
  manifest: ExtensionManifest;
  worker: ExtensionWorkerLike;
  ready: boolean;
  css: string;
  commandStates: Map<string, ExtensionCommandState>;
  resolveReady: () => void;
}

export class ExtensionHost {
  private readonly options: ExtensionHostOptions;
  private readonly runtimes = new Map<string, Runtime>();

  constructor(options: ExtensionHostOptions) {
    this.options = options;
  }

  /** Load and start an extension package. Invalid manifests are reported quietly. */
  load(pkg: ExtensionPackage): Promise<void> {
    const manifest = parseExtensionManifest(pkg.manifest);
    if (!manifest) {
      this.notice('An extension manifest is invalid and was not loaded.');
      return Promise.resolve();
    }
    if (this.runtimes.has(manifest.id)) {
      this.notice(`Extension "${manifest.name}" is already loaded.`);
      return Promise.resolve();
    }
    if (!pkg.moduleKey && !pkg.moduleUrl) {
      this.notice(`Extension "${manifest.name}" has no module to load.`);
      return Promise.resolve();
    }
    let worker: ExtensionWorkerLike;
    try {
      worker = this.options.createWorker();
    } catch (err) {
      this.notice(`${manifest.name}: could not start its worker (${errorMessage(err)}).`);
      return Promise.resolve();
    }
    let resolveReady: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const runtime: Runtime = {
      manifest,
      worker,
      ready: false,
      css: '',
      commandStates: new Map(manifest.commands.map((command) => [command.id, { active: false }])),
      resolveReady,
    };
    this.runtimes.set(manifest.id, runtime);
    worker.addEventListener('message', (event) => this.onWorkerMessage(runtime, event.data));
    worker.addEventListener('error', () => {
      this.notice(`${manifest.name}: the extension worker stopped with an error.`);
      if (!runtime.ready) {
        runtime.ready = true;
        runtime.resolveReady();
      }
      this.changed();
    });
    const init: HostToWorkerMessage = {
      type: 'init',
      manifest,
      moduleKey: pkg.moduleKey,
      moduleUrl: pkg.moduleUrl,
    };
    worker.postMessage(init);
    this.changed();
    return ready;
  }

  async loadAll(packages: ExtensionPackage[]): Promise<void> {
    for (const pkg of packages) {
      await this.load(pkg);
    }
  }

  shutdown(): void {
    for (const runtime of this.runtimes.values()) {
      try {
        runtime.worker.terminate();
      } catch {
        // ignore
      }
    }
    this.runtimes.clear();
    this.changed();
  }

  injectedCss(): string {
    const parts: string[] = [];
    for (const runtime of this.runtimes.values()) {
      if (runtime.css.trim()) parts.push(runtime.css);
    }
    return parts.join('\n');
  }

  commands(): ExtensionCommandEntry[] {
    const entries: ExtensionCommandEntry[] = [];
    for (const runtime of this.runtimes.values()) {
      for (const command of runtime.manifest.commands) {
        const state = runtime.commandStates.get(command.id);
        entries.push({
          extensionId: runtime.manifest.id,
          extensionName: runtime.manifest.name,
          commandId: command.id,
          title: state?.title || command.title,
          description: command.description,
          icon: command.icon,
          active: state?.active === true,
          ready: runtime.ready,
        });
      }
    }
    return entries;
  }

  runCommand(extensionId: string, commandId: string): void {
    const runtime = this.runtimes.get(extensionId);
    if (!runtime || !runtime.ready) return;
    if (!runtime.manifest.commands.some((command) => command.id === commandId)) return;
    const message: HostToWorkerMessage = {
      type: 'run-command',
      requestId: this.nextCommandRequest(),
      commandId,
    };
    try {
      runtime.worker.postMessage(message);
    } catch (err) {
      this.notice(`${runtime.manifest.name}: ${errorMessage(err)}`);
    }
  }

  private commandCounter = 0;

  private nextCommandRequest(): number {
    this.commandCounter += 1;
    return this.commandCounter;
  }

  private changed(): void {
    try {
      this.options.onChanged?.();
    } catch {
      // A UI update failure must not break extension messages.
    }
  }

  private notice(message: string): void {
    try {
      this.options.onNotice?.(message);
    } catch {
      // ignore
    }
  }

  private hasPermission(runtime: Runtime, permission: ExtensionManifest['permissions'][number]): boolean {
    return runtime.manifest.permissions.includes(permission);
  }

  private onWorkerMessage(runtime: Runtime, raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const message = raw as WorkerToHostMessage;
    switch (message.type) {
      case 'ready': {
        runtime.ready = true;
        runtime.resolveReady();
        this.changed();
        break;
      }
      case 'error': {
        this.notice(`${runtime.manifest.name}: ${typeof message.message === 'string' ? message.message : 'extension error'}`);
        break;
      }
      case 'styles': {
        if (!this.hasPermission(runtime, 'contentStyles')) {
          this.notice(`${runtime.manifest.name}: it tried to inject CSS without the contentStyles permission.`);
          return;
        }
        const check = sanitizeExtensionCss(message.css);
        if (!check.ok) {
          this.notice(`${runtime.manifest.name}: ${check.message}`);
          return;
        }
        if (runtime.css !== check.css) {
          runtime.css = check.css;
          this.changed();
        }
        break;
      }
      case 'command-state': {
        if (!this.hasPermission(runtime, 'commands')) return;
        if (!runtime.manifest.commands.some((command) => command.id === message.commandId)) return;
        const previous = runtime.commandStates.get(message.commandId) ?? {};
        runtime.commandStates.set(message.commandId, { ...previous, ...clampCommandState(message.state) });
        this.changed();
        break;
      }
      case 'command-done': {
        if (!message.ok) {
          this.notice(`${runtime.manifest.name}: ${message.error || 'the command failed.'}`);
        }
        break;
      }
      case 'rpc': {
        void this.handleRpc(runtime, message.requestId, message.method, message.args);
        break;
      }
      default:
        break;
    }
  }

  private async handleRpc(runtime: Runtime, requestId: number, method: string, rawArgs: unknown): Promise<void> {
    const args = rawArgs && typeof rawArgs === 'object' ? (rawArgs as Record<string, unknown>) : {};
    try {
      let value: unknown;
      switch (method) {
        case 'storage.get': {
          this.require(runtime, 'storage');
          const key = normalizeStorageKey(args.key);
          if (!key) throw new Error('The storage key is not valid.');
          value = this.options.storage.read(runtime.manifest.id, key) ?? null;
          break;
        }
        case 'storage.set': {
          this.require(runtime, 'storage');
          const key = normalizeStorageKey(args.key);
          if (!key) throw new Error('The storage key is not valid.');
          const checked = sanitizeStorageValue(args.value);
          if (!checked.ok) throw new Error(checked.message);
          if (!this.options.storage.write(runtime.manifest.id, key, checked.value)) {
            throw new Error('The extension storage could not be saved.');
          }
          value = true;
          break;
        }
        case 'network.fetch': {
          this.require(runtime, 'network');
          const check = validateExtensionNetworkUrl(args.url);
          if (!check.ok) throw new Error(check.message);
          const response = await this.options.fetchPublic(check.url);
          const body = await response.text();
          if (new TextEncoder().encode(body).length > EXTENSION_LIMITS.maxResponseBytes) {
            throw new Error('The response is larger than the extension fetch limit.');
          }
          value = {
            status: response.status,
            contentType: response.headers.get('content-type') || '',
            body,
          };
          break;
        }
        case 'tabs.getActive': {
          this.require(runtime, 'tabs');
          value = this.options.getActiveTab();
          break;
        }
        default:
          throw new Error('Unknown extension request.');
      }
      this.postRpcResult(runtime, { type: 'rpc-result', requestId, ok: true, value });
    } catch (err) {
      this.postRpcResult(runtime, { type: 'rpc-result', requestId, ok: false, error: errorMessage(err) });
    }
  }

  private postRpcResult(runtime: Runtime, message: HostToWorkerMessage): void {
    try {
      runtime.worker.postMessage(message);
    } catch {
      // Worker already stopped; the extension is quiet.
    }
  }

  private require(runtime: Runtime, permission: ExtensionManifest['permissions'][number]): void {
    if (!this.hasPermission(runtime, permission)) {
      throw new Error(`Extension permission "${permission}" is required.`);
    }
  }
}
