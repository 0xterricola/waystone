import { identityId } from './identity';

export type RegistryKind = 'legacy' | 'native';

export interface CustodyRecord {
  kind: RegistryKind;
  fid: string;
  custody: string;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' ||
      Array.isArray(value)) {
    throw new Error('Invalid registry response');
  }

  return value as Record<string, unknown>;
}

function normalizeAddress(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^0x[0-9a-f]{40}$/i.test(value) ||
    /^0x0{40}$/i.test(value)
  ) {
    throw new Error('Invalid custody address');
  }

  return value.toLowerCase();
}

function normalizeFid(value: unknown): string {
  if (
    typeof value === 'number' &&
    !Number.isSafeInteger(value)
  ) {
    throw new Error('Unsafe numeric FID');
  }

  if (typeof value !== 'number' &&
      typeof value !== 'string') {
    throw new Error('Invalid FID');
  }

  const fid = String(value);

  identityId({ network: 'hypersnap', fid });

  return fid;
}

export function parseCustodyRecord(
  kind: RegistryKind,
  payload: unknown,
  expectedAddress: string
): CustodyRecord {
  const data = object(payload);
  const fid = normalizeFid(data.fid);
  const expected = normalizeAddress(expectedAddress);

  let custody: string;

  if (kind === 'legacy') {
    if (
      data.type !== 'EVENT_TYPE_ID_REGISTER' ||
      data.chainId !== 10
    ) {
      throw new Error('Invalid legacy registry event');
    }

    const body = object(data.idRegisterEventBody);

    if (
      body.eventType !== 'Register' &&
      body.eventType !== 'Transfer'
    ) {
      throw new Error('Unsupported registry event');
    }

    custody = normalizeAddress(body.to);
  } else if (kind === 'native') {
    custody = normalizeAddress(data.custodyAddress);
  } else {
    throw new Error('Invalid registry kind');
  }

  if (custody !== expected) {
    throw new Error('Registry custody mismatch');
  }

  return { kind, fid, custody };
}

export function requireRegistryAgreement(
  records: readonly CustodyRecord[]
): CustodyRecord {
  if (records.length < 2) {
    throw new Error('Insufficient registry agreement');
  }

  const first = records[0];

  if (records.some(record =>
    record.fid !== first.fid ||
    record.custody !== first.custody ||
    record.kind !== first.kind
  )) {
    throw new Error('Conflicting registry ownership');
  }

  return { ...first };
}

const AUTH_NODES = [
  'https://haatz.quilibrium.com',
  'https://hypersnap.imgnai.com'
] as const;

export const MAX_REGISTRY_RESPONSE_BYTES = 64 * 1024;

export async function readRegistryResponse(
  response: Response,
  signal: AbortSignal
): Promise<unknown> {
  signal.throwIfAborted();

  const length = response.headers.get('content-length');

  if (
    length !== null &&
    Number(length) > MAX_REGISTRY_RESPONSE_BYTES
  ) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Registry response too large');
  }

  if (!response.body) {
    throw new Error('Missing registry response body');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {
    fatal: true
  });

  let bytes = 0;
  let text = '';
  let complete = false;

  try {
    while (true) {
      signal.throwIfAborted();

      const { done, value } = await reader.read();

      signal.throwIfAborted();

      if (done) break;

      bytes += value.byteLength;

      if (bytes > MAX_REGISTRY_RESPONSE_BYTES) {
        throw new Error('Registry response too large');
      }

      text += decoder.decode(value, { stream: true });
    }

    text += decoder.decode();
    complete = true;

    return JSON.parse(text) as unknown;
  } finally {
    if (!complete) {
      void reader.cancel().catch(() => {});
    }

    reader.releaseLock();
  }
}

async function lookupCustody(
  node: string,
  kind: RegistryKind,
  address: string,
  signal: AbortSignal
): Promise<CustodyRecord | null> {
  signal.throwIfAborted();

  const path = kind === 'legacy'
    ? `/v1/onChainIdRegistryEventByAddress?address=${address}`
    : `/v1/nativeAccount?custody=${address}`;

  const response = await fetch(node + path, {
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer'
  });

  const payload = await readRegistryResponse(
    response, signal
  );

  if (response.status === 400) {
    const data = object(payload);

    const expected = kind === 'legacy'
      ? 'no id-registry event for address'
      : 'native account not found';

    if (
      typeof data.error_detail === 'string' &&
      data.error_detail.startsWith(
        `status: NotFound, message: "${expected}"`
      )
    ) {
      return null;
    }
  }

  if (!response.ok) {
    throw new Error('Hypersnap registry unavailable');
  }

  return parseCustodyRecord(kind, payload, address);
}

export async function resolveHypersnapCustody(
  address: string,
  signal: AbortSignal
): Promise<CustodyRecord> {
  const custody = normalizeAddress(address);

  const requestSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(45000)
  ]);

  const records = await Promise.all(
    AUTH_NODES.map(async node => {
      const [legacy, native] = await Promise.all([
        lookupCustody(
          node, 'legacy', custody, requestSignal
        ),
        lookupCustody(
          node, 'native', custody, requestSignal
        )
      ]);

      if (legacy && native) {
        throw new Error('Ambiguous Hypersnap ownership');
      }

      return legacy ?? native;
    })
  );

  requestSignal.throwIfAborted();

  if (records.every(record => record === null)) {
    throw new Error('No Hypersnap account found');
  }

  const found = records.filter(
    (record): record is CustodyRecord => record !== null
  );

  return requireRegistryAgreement(found);
}
