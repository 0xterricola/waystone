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
