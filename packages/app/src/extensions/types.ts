// Shared types for the TypeScript extension host, the Web Worker sandbox and
// the page shell. Extensions never get DOM, network or OS access directly.

export const EXTENSION_PERMISSIONS = ['commands', 'contentStyles', 'storage', 'network', 'tabs'] as const;
export type ExtensionPermission = (typeof EXTENSION_PERMISSIONS)[number];

export const EXTENSION_LIMITS = {
  maxCommands: 8,
  maxCssBytes: 32 * 1024,
  maxStorageKeyLength: 128,
  maxStorageValueBytes: 64 * 1024,
  maxResponseBytes: 512 * 1024,
  maxFetchUrlLength: 2048,
} as const;

export interface ExtensionCommandManifest {
  id: string;
  title: string;
  description?: string;
  icon?: string;
}

export interface ExtensionManifest {
  manifestVersion: 1;
  id: string;
  name: string;
  version: string;
  description: string;
  permissions: ExtensionPermission[];
  commands: ExtensionCommandManifest[];
}

/**
 * An extension package entry. TypeScript sources compile to JavaScript chunks in
 * the app build; the Web Worker loads the chunk on demand. `moduleKey` maps to a
 * bundled extension module, while `moduleUrl` can point at any same-origin JS
 * module (the path a QuickJS extension compiler would also produce).
 */
export interface ExtensionPackage {
  manifest: ExtensionManifest;
  moduleKey?: string;
  moduleUrl?: string;
}

export interface ExtensionCommandState {
  active?: boolean;
  title?: string;
}

export interface ExtensionCommandEntry {
  extensionId: string;
  extensionName: string;
  commandId: string;
  title: string;
  description?: string;
  icon?: string;
  active: boolean;
  ready: boolean;
}

export interface ActiveTabInfo {
  url: string;
  title: string;
  isPrivate: boolean;
}

export interface ExtensionNetworkResponse {
  status: number;
  contentType: string;
  body: string;
}

export type ExtensionRpcMethod = 'storage.get' | 'storage.set' | 'network.fetch' | 'tabs.getActive';

export type HostToWorkerMessage =
  | {
      type: 'init';
      manifest: ExtensionManifest;
      moduleKey?: string;
      moduleUrl?: string;
    }
  | { type: 'run-command'; requestId: number; commandId: string }
  | { type: 'rpc-result'; requestId: number; ok: boolean; value?: unknown; error?: string };

export type WorkerToHostMessage =
  | { type: 'ready'; commands: string[] }
  | { type: 'command-done'; requestId: number; ok: boolean; error?: string }
  | { type: 'styles'; css: string }
  | { type: 'command-state'; commandId: string; state: ExtensionCommandState }
  | { type: 'rpc'; requestId: number; method: ExtensionRpcMethod; args: unknown }
  | { type: 'error'; message: string };
