// Manifest parsing and validation for extensions. The host rejects anything
// malformed instead of guessing, and never lets an extension declare a
// permission outside the allowlist.

import {
  EXTENSION_LIMITS,
  EXTENSION_PERMISSIONS,
  type ExtensionCommandManifest,
  type ExtensionManifest,
  type ExtensionPermission,
} from './types';

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const COMMAND_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const ICON_PATTERN = /^[a-z][a-z0-9-]{1,24}$/;
const PERMISSION_SET = new Set<string>(EXTENSION_PERMISSIONS);

function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > max) return null;
  return text;
}

function parseCommand(raw: unknown): ExtensionCommandManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === 'string' && COMMAND_PATTERN.test(item.id) ? item.id : null;
  const title = boundedText(item.title, 80);
  if (!id || !title) return null;
  const command: ExtensionCommandManifest = { id, title };
  if (item.description !== undefined) {
    const description = boundedText(item.description, 200);
    if (!description) return null;
    command.description = description;
  }
  if (item.icon !== undefined) {
    if (typeof item.icon !== 'string' || !ICON_PATTERN.test(item.icon)) return null;
    command.icon = item.icon;
  }
  return command;
}

/** Validate and normalize an untrusted manifest object. Returns null when invalid. */
export function parseExtensionManifest(raw: unknown): ExtensionManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  if (item.manifestVersion !== 1) return null;
  const id = typeof item.id === 'string' && ID_PATTERN.test(item.id) ? item.id : null;
  const name = boundedText(item.name, 64);
  const version = boundedText(item.version, 24);
  const description = typeof item.description === 'string' ? item.description.trim().slice(0, 240) : '';
  if (!id || !name || !version) return null;

  if (!Array.isArray(item.permissions)) return null;
  const permissions: ExtensionPermission[] = [];
  for (const value of item.permissions) {
    if (typeof value !== 'string' || !PERMISSION_SET.has(value)) return null;
    const permission = value as ExtensionPermission;
    if (!permissions.includes(permission)) permissions.push(permission);
  }

  const rawCommands = item.commands ?? [];
  if (!Array.isArray(rawCommands) || rawCommands.length > EXTENSION_LIMITS.maxCommands) return null;
  const commands: ExtensionCommandManifest[] = [];
  const seenCommands = new Set<string>();
  for (const rawCommand of rawCommands) {
    const command = parseCommand(rawCommand);
    if (!command || seenCommands.has(command.id)) return null;
    seenCommands.add(command.id);
    commands.push(command);
  }
  if (commands.length > 0 && !permissions.includes('commands')) return null;

  return {
    manifestVersion: 1,
    id,
    name,
    version,
    description,
    permissions,
    commands,
  };
}
