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

const STARTER_CARTRIDGES: unknown[] = [
  {
    "format": "caster-list",
    "version": 1,
    "id": "c338b165-e206-4c75-bb18-04900a5027b6",
    "revision": 1,
    "name": "poidh top 100",
    "description": "the top 100 users on poidh.xyz/leaderboard who also have a FC/HS handle (snapshot Dec 2026)",
    "emoji": "📋",
    "network": "combined",
    "accounts": [
      247898,
      14364,
      191449,
      18723,
      644823,
      6048,
      5650,
      3621,
      10174,
      4895,
      7341,
      17064,
      2904,
      8152,
      475488,
      264668,
      99,
      212703,
      317777,
      397668,
      6886,
      527771,
      453066,
      853370,
      12048,
      15983,
      15211,
      2210,
      1127682,
      361974,
      1,
      13089,
      270504,
      7097,
      18077,
      19640,
      8332,
      509578,
      1725,
      314353,
      21485,
      526763,
      17324,
      13874,
      1331766,
      1019663,
      15207,
      3319217,
      2091,
      312016,
      443978,
      1104991,
      1377953,
      196278,
      416580,
      191648,
      1119246,
      940141,
      196509,
      4163,
      942435,
      251849,
      510796,
      2855,
      264608,
      212672,
      461719,
      1036860,
      875987,
      12239,
      939138,
      6786,
      469678
    ],
    "curator": {
      "network": "farcaster",
      "fid": 2210,
      "username": "kenny"
    },
    "verified": true,
    "proof": {
      "alg": "ed25519",
      "fid": 2210,
      "signer": "0x69b37120a57bcf9d7272fc30188fa28d28a4babb74bc49222f40c15ce1e07678",
      "keyOn": "farcaster",
      "signedAt": "2026-12-05T03:29:09.696Z",
      "contentHash": "sha256:4f8cdc5ad2106160506621fcb829be3051da7f33533ef56404ccf65749795f49",
      "message": "caster-list v1\ncurator fid: 2210\ncontent: sha256:4f8cdc5ad2106160506621fcb829be3051da7f33533ef56404ccf65749795f49\nsigned at: 2026-12-05T03:29:09.696Z",
      "signature": "0x247c99fde293a79245ec82342204ee44971746973c405ed3053bef21eebeb01233aca03555d686d6ec9037fe427e3dccc6b16ddac6d35a6f03dcdd197ee97c03"
    },
    "synced": true,
    "url": "https://tabbycats.party/f/QyLfjTkq"
  },
  {
    "format": "caster-list",
    "version": 1,
    "id": "e57c6daf-f22e-4e60-8e5e-772cfac5db59",
    "revision": 1,
    "name": "Who's Paying",
    "emoji": "📋",
    "network": "combined",
    "accounts": [
      2210,
      814040,
      3757,
      19640,
      3351620,
      1079922,
      13089,
      214447,
      20005,
      360439,
      4167,
      5818,
      6236
    ],
    "curator": {
      "network": "farcaster",
      "fid": 1017205,
      "username": "coolhat"
    },
    "verified": true,
    "proof": {
      "alg": "ed25519",
      "fid": 1017205,
      "signer": "0x813d7efbf5c533dae590e774d2f56b4219ca2233926d46c0773800e66d86b543",
      "keyOn": "farcaster",
      "signedAt": "2026-12-04T21:24:34.379Z",
      "contentHash": "sha256:aedca981e6010b9083c9c515e466488c76c576bdb2cb030a8c3b82d1d9aa900a",
      "message": "caster-list v1\ncurator fid: 1017205\ncontent: sha256:aedca981e6010b9083c9c515e466488c76c576bdb2cb030a8c3b82d1d9aa900a\nsigned at: 2026-12-04T21:24:34.379Z",
      "signature": "0x60a1c0df6015fecb3d642b6996cd8c4365f5b7199840ac743b481f57113ee8408e0afed599c83ccfe3e15d7c80c6a51b44c62559732a7dd3fcc1f2165c2ffa08"
    },
    "synced": true,
    "url": "https://tabbycats.party/f/fCN4Wusb"
  }
];

/**
 * Bundled Exchange catalog.
 * Browsing does not contact external publishers.
 */
export function installCatalogCartridge(
  library: Cartridge[],
  candidate: Cartridge,
  persist: (items: Cartridge[]) => void = saveLibrary
): {
  library: Cartridge[];
  cartridge: Cartridge;
  selection: number;
  alreadyInstalled: boolean;
} {
  const cartridge = parseCartridge(candidate);
  const duplicate = findDuplicateCartridge(
    library, cartridge
  );

  if (duplicate) {
    return {
      library,
      cartridge: duplicate,
      selection: library.indexOf(duplicate) + 1,
      alreadyInstalled: true
    };
  }

  const next = [...library, cartridge];

  persist(next);

  return {
    library: next,
    cartridge,
    selection: next.length,
    alreadyInstalled: false
  };
}

export function getExchangeCatalog(): Cartridge[] {
  return STARTER_CARTRIDGES.map(value =>
    parseCartridge(
      JSON.parse(JSON.stringify(value))
    )
  );
}

export function cartridgeCurator(
  cartridge: Cartridge
): string | undefined {
  const curator = cartridge.curator;

  if (curator && typeof curator === 'object') {
    const username = (curator as Record<string, unknown>).username;

    if (
      typeof username === 'string' &&
      /^[a-zA-Z0-9_.-]{1,64}$/.test(username)
    ) {
      return '@' + username;
    }
  }

  return cartridge.author;
}

const KEY = 'waystone:cartridges:v1';

export function loadLibrary(): Cartridge[] {
  try {
    const stored = localStorage.getItem(KEY);

    if (stored === null) {
      const starters = STARTER_CARTRIDGES.map(parseCartridge);
      saveLibrary(starters);
      return starters;
    }

    const value = JSON.parse(stored);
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
