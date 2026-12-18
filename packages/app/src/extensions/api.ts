// The TypeScript API that an extension author sees inside the worker sandbox.
// Every method is permission checked by the worker and again by the host.

import type { ExtensionCommandState } from './types';

export interface QuadtonFetchResponse {
  status: number;
  contentType: string;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type ExtensionCommandHandler = (event: { commandId: string }) => void | Promise<void>;

export interface QuadtonExtensionApi {
  readonly manifest: Readonly<{ id: string; name: string; version: string }>;
  readonly commands: {
    onCommand(commandId: string, handler: ExtensionCommandHandler): void;
    setState(commandId: string, state: ExtensionCommandState): void;
  };
  readonly contentStyles: {
    /** Replace the CSS this extension injects into engine-rendered pages. */
    set(css: string): void;
  };
  readonly storage: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
  };
  readonly network: {
    /** GET a public http(s) URL through the browser privacy proxy. */
    fetch(url: string): Promise<QuadtonFetchResponse>;
  };
  readonly tabs: {
    /** Read only metadata for the active tab. Requires the "tabs" permission. */
    getActive(): Promise<{ url: string; title: string; isPrivate: boolean } | null>;
  };
}

export type ExtensionActivate = (api: QuadtonExtensionApi) => void | Promise<void>;

export interface ExtensionModule {
  default?: ExtensionActivate;
  activate?: ExtensionActivate;
}
