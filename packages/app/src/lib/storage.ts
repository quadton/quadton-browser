// Small safe wrapper around localStorage. Nothing here is ever sent anywhere.

const memory = new Map<string, string>();
let useMemory = false;

function storage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (useMemory) return null;
  try {
    const s = window.localStorage;
    const probe = '__quadton_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    useMemory = true;
    return null;
  }
}

export function readRaw(key: string): string | null {
  const s = storage();
  if (!s) return memory.get(key) ?? null;
  try {
    return s.getItem(key);
  } catch {
    return null;
  }
}

export function writeRaw(key: string, value: string): boolean {
  const s = storage();
  if (!s) {
    memory.set(key, value);
    return true;
  }
  try {
    s.setItem(key, value);
    return true;
  } catch {
    // Quota exceeded: keep working in memory for this session.
    memory.set(key, value);
    return false;
  }
}

export function removeRaw(key: string): void {
  const s = storage();
  if (s) {
    try {
      s.removeItem(key);
    } catch {
      // ignore
    }
  }
  memory.delete(key);
}

export function readJson<T>(key: string, fallback: T): T {
  const raw = readRaw(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): boolean {
  try {
    return writeRaw(key, JSON.stringify(value));
  } catch {
    return false;
  }
}

export function makeId(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  } catch {
    // ignore
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
