import type { Source } from '../protocol/sources';

export interface Cartridge {
  format: 'caster-list';
  version: 1;
  name: string;
  network: Source;
  accounts: number[];
  hideReplies?: boolean;
  [key: string]: unknown;
}

export function parseCartridge(value: unknown): Cartridge {
  const c = value as Cartridge;

  if (
    !c ||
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
    )
  ) {
    throw new Error('Unsupported or invalid cartridge');
  }

  return c;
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

export async function importCartridge(input: string) {
  const text = input.trim();

  if (text.startsWith('{')) {
    return parseCartridge(JSON.parse(text));
  }

  const url = new URL(text);
  if (url.protocol !== 'https:') {
    throw new Error('HTTPS required');
  }

  if (
    url.hostname === 'tabbycats.party' &&
    /^\/f\/[A-Za-z0-9]{8}\/?$/.test(url.pathname)
  ) {
    url.pathname = url.pathname.replace(/\/$/, '') + '.json';
  }

  const response = await fetch(url, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer'
  });

  if (!response.ok) {
    throw new Error(`Import failed: ${response.status}`);
  }

  return parseCartridge(await response.json());
}

export function exportCartridge(cartridge: Cartridge) {
  const blob = new Blob(
    [JSON.stringify(cartridge, null, 2)],
    { type: 'application/json' }
  );

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'cartridge.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
