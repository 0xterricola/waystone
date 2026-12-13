export function normalizeRemovalHash(
  value: unknown
): string | null {
  if (typeof value !== 'string') return null;

  if (/^0x[0-9a-f]{40}$/i.test(value)) {
    return value.toLowerCase();
  }

  if (!/^[A-Za-z0-9+/]{27}=$/.test(value)) {
    return null;
  }

  try {
    const bytes = atob(value);

    if (bytes.length !== 20 || btoa(bytes) !== value) {
      return null;
    }

    return '0x' + Array.from(
      bytes,
      byte => byte.charCodeAt(0).toString(16).padStart(2, '0')
    ).join('');
  } catch {
    return null;
  }
}

export function castRemovalKey(
  fid: unknown,
  hash: unknown
): string | null {
  if (typeof fid === 'number') {
    if (!Number.isSafeInteger(fid) || fid <= 0) return null;
    fid = String(fid);
  }

  if (typeof fid !== 'string' ||
      !/^[1-9][0-9]{0,19}$/.test(fid) ||
      BigInt(fid) > 18446744073709551615n) {
    return null;
  }

  const normalized = normalizeRemovalHash(hash);

  return normalized ? `${fid}:${normalized}` : null;
}

export function isRemovedCast(
  removed: ReadonlySet<string>,
  cast: { fid: number | string; hash: string }
): boolean {
  const key = castRemovalKey(cast.fid, cast.hash);
  return key !== null && removed.has(key);
}
