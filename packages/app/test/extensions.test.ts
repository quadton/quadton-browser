import { describe, expect, it } from 'vitest';
import { ExtensionHost, type ExtensionWorkerLike } from '../src/extensions/extension-host';
import { parseExtensionManifest } from '../src/extensions/manifest';
import {
  clampCommandState,
  normalizeStorageKey,
  sanitizeExtensionCss,
  sanitizeStorageValue,
  validateExtensionNetworkUrl,
} from '../src/extensions/policy';
import { SAMPLE_EXTENSION_MANIFEST } from '../src/extensions/sample/manifest';
import activate from '../src/extensions/sample/extension';
import type { ExtensionManifest, ExtensionPackage } from '../src/extensions/types';
import type { QuadtonExtensionApi } from '../src/extensions/api';

class FakeWorker implements ExtensionWorkerLike {
  sent: unknown[] = [];
  terminated = false;
  private messageListeners: Array<(event: { data: unknown }) => void> = [];
  private errorListeners: Array<(event: unknown) => void> = [];

  postMessage(message: unknown): void {
    this.sent.push(message);
  }

  addEventListener(type: 'message' | 'error', listener: ((event: { data: unknown }) => void) | ((event: unknown) => void)): void {
    if (type === 'message') this.messageListeners.push(listener as (event: { data: unknown }) => void);
    else this.errorListeners.push(listener as (event: unknown) => void);
  }

  emitMessage(data: unknown): void {
    for (const listener of this.messageListeners) listener({ data });
  }

  emitError(error: unknown): void {
    for (const listener of this.errorListeners) listener(error);
  }

  terminate(): void {
    this.terminated = true;
  }

  rpcResults(): Array<Record<string, unknown>> {
    return this.sent.filter((m) => (m as { type?: string }).type === 'rpc-result') as Array<Record<string, unknown>>;
  }
}

const baseManifest: ExtensionManifest = {
  manifestVersion: 1,
  id: 'test.extension',
  name: 'Test Extension',
  version: '1.0.0',
  description: 'Test manifest',
  permissions: ['commands', 'contentStyles', 'storage', 'network', 'tabs'],
  commands: [{ id: 'run', title: 'Run test command', icon: 'star' }],
};

function setup(manifest: ExtensionManifest = baseManifest, overrides: Partial<ConstructorParameters<typeof ExtensionHost>[0]> = {}) {
  const worker = new FakeWorker();
  const stored = new Map<string, unknown>();
  const fetched: string[] = [];
  const notices: string[] = [];
  let changes = 0;
  const host = new ExtensionHost({
    createWorker: () => worker,
    storage: {
      read: (extensionId, key) => stored.get(`${extensionId}:${key}`),
      write: (extensionId, key, value) => {
        stored.set(`${extensionId}:${key}`, value);
        return true;
      },
    },
    fetchPublic: async (url) => {
      fetched.push(url);
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
    getActiveTab: () => ({ url: 'https://example.com/page', title: 'Example', isPrivate: false }),
    onChanged: () => {
      changes += 1;
    },
    onNotice: (message) => notices.push(message),
    ...overrides,
  });
  return {
    host,
    worker,
    stored,
    fetched,
    notices,
    changes: () => changes,
  };
}

async function loadHost(host: ExtensionHost, worker: FakeWorker, manifest: ExtensionManifest = baseManifest): Promise<void> {
  const pkg: ExtensionPackage = { manifest, moduleKey: 'test.extension' };
  const ready = host.load(pkg);
  worker.emitMessage({ type: 'ready', commands: manifest.commands.map((c) => c.id) });
  await ready;
}

describe('extension manifest validation', () => {
  it('accepts the sample manifest and normalizes empty commands', () => {
    const manifest = parseExtensionManifest(SAMPLE_EXTENSION_MANIFEST);
    expect(manifest?.id).toBe('sample.reading-tint');
    expect(manifest?.commands).toHaveLength(1);
    const minimal = parseExtensionManifest({ ...baseManifest, commands: undefined, permissions: ['storage'] });
    expect(minimal?.commands).toEqual([]);
  });

  it('rejects bad versions, permissions, ids and commands', () => {
    expect(parseExtensionManifest({ ...baseManifest, manifestVersion: 2 })).toBeNull();
    expect(parseExtensionManifest({ ...baseManifest, id: 'A' })).toBeNull();
    expect(parseExtensionManifest({ ...baseManifest, permissions: ['cookies'] })).toBeNull();
    expect(parseExtensionManifest({ ...baseManifest, permissions: ['storage'] })).toBeNull();
    expect(parseExtensionManifest({ ...baseManifest, commands: [{ id: 'run', title: '' }] })).toBeNull();
    expect(
      parseExtensionManifest({
        ...baseManifest,
        commands: [
          { id: 'run', title: 'One' },
          { id: 'run', title: 'Two' },
        ],
      }),
    ).toBeNull();
    expect(
      parseExtensionManifest({
        ...baseManifest,
        commands: Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, title: `Command ${i}` })),
      }),
    ).toBeNull();
  });
});

describe('extension privacy and size policy', () => {
  it('allows public http(s) URLs and blocks private hosts, ports and credentials', () => {
    expect(validateExtensionNetworkUrl('https://example.com/data?x=1')).toEqual({ ok: true, url: 'https://example.com/data?x=1' });
    expect(validateExtensionNetworkUrl('http://example.org/').ok).toBe(true);
    const blocked = [
      'http://127.0.0.1/',
      'http://localhost/',
      'http://192.168.1.2/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'ftp://example.com/',
      'https://example.com:8443/',
      'https://user:pass@example.com/',
      'javascript:alert(1)',
      'https://intranet/',
      'https://printer.local/',
    ];
    for (const url of blocked) {
      expect(validateExtensionNetworkUrl(url).ok, url).toBe(false);
    }
  });

  it('limits CSS, storage keys and stored values', () => {
    expect(sanitizeExtensionCss('body { color: #123456; }').ok).toBe(true);
    expect(sanitizeExtensionCss('@import url(https://example.com/a.css);').ok).toBe(false);
    expect(sanitizeExtensionCss('body { width: expression(alert(1)); }').ok).toBe(false);
    expect(sanitizeExtensionCss('x'.repeat(40 * 1024)).ok).toBe(false);
    expect(normalizeStorageKey('enabled')).toBe('enabled');
    expect(normalizeStorageKey('bad key')).toBeNull();
    expect(normalizeStorageKey('x'.repeat(200))).toBeNull();
    expect(sanitizeStorageValue({ a: 1 }).ok).toBe(true);
    expect(sanitizeStorageValue('x'.repeat(70 * 1024)).ok).toBe(false);
    expect(sanitizeStorageValue(undefined).ok).toBe(false);
    expect(clampCommandState({ active: true, title: '  New title  ', extra: 1 })).toEqual({ active: true, title: 'New title' });
  });
});

describe('ExtensionHost permissions and messaging', () => {
  it('loads an extension, runs commands and applies state and CSS', async () => {
    const { host, worker, notices } = setup();
    await loadHost(host, worker);
    expect(worker.sent[0]).toMatchObject({ type: 'init', manifest: baseManifest, moduleKey: 'test.extension' });
    const entries = host.commands();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ extensionId: 'test.extension', commandId: 'run', title: 'Run test command', active: false, ready: true });

    worker.emitMessage({ type: 'command-state', commandId: 'run', state: { active: true, title: 'Turn off' } });
    expect(host.commands()[0]).toMatchObject({ active: true, title: 'Turn off' });
    expect(host.injectedCss()).toBe('');

    worker.emitMessage({ type: 'styles', css: 'body { background-color: #fff4d6 !important; }' });
    expect(host.injectedCss()).toContain('#fff4d6');
    worker.emitMessage({ type: 'styles', css: '@import url(https://example.com/x.css);' });
    expect(host.injectedCss()).toContain('#fff4d6');
    expect(notices.some((n) => n.includes('@import'))).toBe(true);

    host.runCommand('test.extension', 'run');
    expect(worker.sent.some((m) => (m as { type?: string }).type === 'run-command')).toBe(true);
    worker.emitMessage({ type: 'command-done', requestId: 1, ok: false, error: 'boom' });
    expect(notices.some((n) => n.includes('boom'))).toBe(true);
    worker.emitMessage({ type: 'error', message: 'quiet error' });
    expect(notices.some((n) => n.includes('quiet error'))).toBe(true);
  });

  it('stores values only when storage permission is present', async () => {
    const { host, worker, stored } = setup();
    await loadHost(host, worker);
    worker.emitMessage({ type: 'rpc', requestId: 1, method: 'storage.set', args: { key: 'enabled', value: true } });
    await new Promise((r) => setTimeout(r, 0));
    expect(stored.get('test.extension:enabled')).toBe(true);
    expect(worker.rpcResults()[0]).toMatchObject({ requestId: 1, ok: true, value: true });
    worker.emitMessage({ type: 'rpc', requestId: 2, method: 'storage.get', args: { key: 'enabled' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(worker.rpcResults()[1]).toMatchObject({ requestId: 2, ok: true, value: true });

    const noStorage = setup({ ...baseManifest, permissions: ['commands'] });
    await loadHost(noStorage.host, noStorage.worker, { ...baseManifest, permissions: ['commands'] });
    noStorage.worker.emitMessage({ type: 'rpc', requestId: 3, method: 'storage.set', args: { key: 'enabled', value: true } });
    await new Promise((r) => setTimeout(r, 0));
    expect(noStorage.stored.size).toBe(0);
    expect(noStorage.worker.rpcResults()[0]).toMatchObject({ requestId: 3, ok: false });
  });

  it('routes extension fetch through the host proxy only and blocks private URLs', async () => {
    const { host, worker, fetched, notices } = setup();
    await loadHost(host, worker);
    worker.emitMessage({ type: 'rpc', requestId: 1, method: 'network.fetch', args: { url: 'http://127.0.0.1/private' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(fetched).toEqual([]);
    expect(worker.rpcResults()[0]).toMatchObject({ requestId: 1, ok: false });
    expect(String(worker.rpcResults()[0].error)).toContain('blocked');

    worker.emitMessage({ type: 'rpc', requestId: 2, method: 'network.fetch', args: { url: 'https://example.com/data' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(fetched).toEqual(['https://example.com/data']);
    expect(worker.rpcResults()[1]).toMatchObject({ requestId: 2, ok: true });
    expect(worker.rpcResults()[1].value).toMatchObject({ status: 200, body: '{"ok":true}' });

    const noNetwork = setup({ ...baseManifest, permissions: ['commands'] });
    await loadHost(noNetwork.host, noNetwork.worker, { ...baseManifest, permissions: ['commands'] });
    noNetwork.worker.emitMessage({ type: 'rpc', requestId: 3, method: 'network.fetch', args: { url: 'https://example.com/data' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(noNetwork.fetched).toEqual([]);
    expect(noNetwork.worker.rpcResults()[0]).toMatchObject({ requestId: 3, ok: false });
    expect(noNetwork.notices).toEqual([]);
  });

  it('checks tab permission and rejects invalid manifests quietly', async () => {
    const { host, worker, notices } = setup();
    await loadHost(host, worker);
    worker.emitMessage({ type: 'rpc', requestId: 1, method: 'tabs.getActive', args: {} });
    await new Promise((r) => setTimeout(r, 0));
    expect(worker.rpcResults()[0]).toMatchObject({
      requestId: 1,
      ok: true,
      value: { url: 'https://example.com/page', title: 'Example', isPrivate: false },
    });

    const tabsManifest: ExtensionManifest = { ...baseManifest, permissions: ['storage'], commands: [] };
    const noTabs = setup(tabsManifest);
    await loadHost(noTabs.host, noTabs.worker, tabsManifest);
    noTabs.worker.emitMessage({ type: 'rpc', requestId: 2, method: 'tabs.getActive', args: {} });
    await new Promise((r) => setTimeout(r, 0));
    expect(noTabs.worker.rpcResults()[0]).toMatchObject({ requestId: 2, ok: false });

    const bad = setup();
    await bad.host.load({ manifest: { ...baseManifest, id: 'x' }, moduleKey: 'bad' });
    expect(bad.worker.sent).toEqual([]);
    expect(bad.notices.length).toBe(1);
    expect(bad.host.commands()).toEqual([]);
  });
});

describe('sample Reading Tint extension', () => {
  it('restores state, toggles CSS and persists through the API', async () => {
    const storage = new Map<string, unknown>();
    const styles: string[] = [];
    const states: Array<{ active?: boolean; title?: string }> = [];
    let handler: ((event: { commandId: string }) => void | Promise<void>) | null = null;
    const api = {
      manifest: { id: 'sample.reading-tint', name: 'Reading Tint', version: '1.0.0' },
      commands: {
        onCommand: (commandId: string, fn: (event: { commandId: string }) => void | Promise<void>) => {
          expect(commandId).toBe('toggle');
          handler = fn;
        },
        setState: (_commandId: string, state: { active?: boolean; title?: string }) => states.push(state),
      },
      contentStyles: {
        set: (css: string) => styles.push(css),
      },
      storage: {
        get: async (key: string) => storage.get(key) ?? null,
        set: async (key: string, value: unknown) => {
          storage.set(key, value);
        },
      },
      network: { fetch: async () => ({ status: 200, contentType: 'text/plain', text: async () => '', json: async () => ({}) }) },
      tabs: { getActive: async () => null },
    } as unknown as QuadtonExtensionApi;

    await activate(api);
    expect(storage.size).toBe(0);
    expect(styles[0]).toBe('');
    expect(states[0]).toMatchObject({ active: false, title: 'Turn on reading tint' });
    expect(handler).not.toBeNull();
    await handler!({ commandId: 'toggle' });
    expect(storage.get('enabled')).toBe(true);
    expect(styles[styles.length - 1]).toContain('#fff4d6');
    expect(states[states.length - 1]).toMatchObject({ active: true, title: 'Turn off reading tint' });
    await handler!({ commandId: 'toggle' });
    expect(storage.get('enabled')).toBe(false);
    expect(styles[styles.length - 1]).toBe('');

    styles.length = 0;
    storage.set('enabled', true);
    await activate(api);
    expect(styles[styles.length - 1]).toContain('#fff4d6');
  });
});
