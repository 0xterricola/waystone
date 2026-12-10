import type { Source } from '../protocol/sources';

export interface Cartridge {
  format: 'caster-list';
  version: 1;
  name: string;
  network: Source;
  accounts: number[];
  hideReplies?: boolean;
  description?: string;
  author?: string;
  emoji?: string;
  homepage?: string;
  [key: string]: unknown;
}

const MAX_IMPORT_BYTES = 256 * 1024;
const IMPORT_TIMEOUT_MS = 15000;

function optionalText(
  value: unknown,
  maxLength: number
): boolean {
  return value === undefined || (
    typeof value === 'string' &&
    value.length <= maxLength
  );
}

function optionalHomepage(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== 'string' || value.length > 2048) {
    return false;
  }

  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password;
  } catch {
    return false;
  }
}

export function parseCartridge(value: unknown): Cartridge {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    throw new Error('Cartridge must be a JSON object');
  }

  const c = value as Cartridge;

  if (
    c.format !== 'caster-list' ||
    c.version !== 1 ||
    typeof c.name !== 'string' ||
    !c.name.trim() ||
    c.name.length > 60 ||
    !['combined', 'farcaster', 'hypersnap'].includes(c.network) ||
    !Array.isArray(c.accounts) ||
    c.accounts.length === 0 ||
    c.accounts.length > 1000 ||
    !c.accounts.every(
      n => Number.isSafeInteger(n) && n > 0
    ) ||
    (
      c.hideReplies !== undefined &&
      typeof c.hideReplies !== 'boolean'
    )
  ) {
    throw new Error('Unsupported or invalid cartridge');
  }

  const cartridge = {
    ...c,
    accounts: [...new Set(c.accounts)]
  };

  // Optional presentation metadata must not invalidate
  // an otherwise compatible caster-list.
  if (!optionalText(c.description, 500)) {
    delete cartridge.description;
  }

  if (!optionalText(c.author, 100)) {
    delete cartridge.author;
  }

  if (!optionalText(c.emoji, 32)) {
    delete cartridge.emoji;
  }

  if (!optionalHomepage(c.homepage)) {
    delete cartridge.homepage;
  }

  return cartridge;
}

function parseImportText(text: string): Cartridge {
  if (new TextEncoder().encode(text).byteLength > MAX_IMPORT_BYTES) {
    throw new Error('Cartridge exceeds 256 KiB');
  }

  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Invalid cartridge JSON');
  }

  return parseCartridge(value);
}

async function readBounded(response: Response): Promise<string> {
  const length = response.headers.get('content-length');

  if (length && Number(length) > MAX_IMPORT_BYTES) {
    await response.body?.cancel();
    throw new Error('Cartridge exceeds 256 KiB');
  }

  if (!response.body) {
    throw new Error('Empty cartridge response');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });

  let bytes = 0;
  let text = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      bytes += value.byteLength;

      if (bytes > MAX_IMPORT_BYTES) {
        throw new Error('Cartridge exceeds 256 KiB');
      }

      text += decoder.decode(value, { stream: true });
    }

    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function cartridgeIdentity(
  cartridge: Cartridge
): string {
  return JSON.stringify([
    cartridge.network,
    cartridge.hideReplies === true,
    [...new Set(cartridge.accounts)].sort((a, b) => a - b)
  ]);
}

export function findDuplicateCartridge(
  library: Cartridge[],
  candidate: Cartridge
): Cartridge | undefined {
  const identity = cartridgeIdentity(candidate);

  return library.find(
    item => cartridgeIdentity(item) === identity
  );
}

const KEY = 'waystone:cartridges:v1';

export function loadLibrary(): Cartridge[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(value)
      ? value.map(parseCartridge)
      : [];
  } catch {
    return [];
  }
}

export function saveLibrary(items: Cartridge[]) {
  localStorage.setItem(KEY, JSON.stringify(items));
}

export async function importCartridge(
  input: string
): Promise<Cartridge> {
  if (new TextEncoder().encode(input).byteLength > MAX_IMPORT_BYTES) {
    throw new Error('Cartridge exceeds 256 KiB');
  }

  const text = input.trim();

  if (!text) {
    throw new Error('Enter cartridge JSON or an HTTPS URL');
  }

  if (text.startsWith('{') || text.startsWith('[')) {
    return parseImportText(text);
  }

  let url: URL;

  try {
    url = new URL(text);
  } catch {
    throw new Error('Invalid cartridge JSON or URL');
  }

  if (url.protocol !== 'https:') {
    throw new Error('HTTPS required');
  }

  if (url.username || url.password) {
    throw new Error('URL credentials are not supported');
  }

  const pathname = url.pathname.endsWith('/')
    ? url.pathname.slice(0, -1)
    : url.pathname;

  const parts = pathname.split('/');

  if (
    url.hostname === 'tabbycats.party' &&
    parts.length === 3 &&
    parts[1] === 'f' &&
    /^[A-Za-z0-9]{8}$/.test(parts[2])
  ) {
    url.pathname = pathname + '.json';
  }

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    IMPORT_TIMEOUT_MS
  );

  try {
    const response = await fetch(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    });

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Import failed: ${response.status}`);
    }

    if (new URL(response.url).protocol !== 'https:') {
      await response.body?.cancel();
      throw new Error('HTTPS required');
    }

    return parseImportText(await readBounded(response));
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('Cartridge import timed out');
    }

    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function importCartridgeFile(
  file: File
): Promise<Cartridge> {
  if (file.size > MAX_IMPORT_BYTES) {
    throw new Error('Cartridge exceeds 256 KiB');
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const text = decoder.decode(await file.arrayBuffer());

  return parseImportText(text);
}

export function exportCartridge(cartridge: Cartridge) {
  const blob = new Blob(
    [JSON.stringify(cartridge, null, 2)],
    { type: 'application/json' }
  );

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const filename = cartridge.name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  a.download = `${filename || 'cartridge'}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
