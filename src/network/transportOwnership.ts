type TransportPurpose = 'tavern' | 'world';

interface Ownership {
  readonly owner: object;
  readonly purpose: TransportPurpose;
}

let ownership: Ownership | null = null;

export function isTransportOccupied(): boolean {
  return ownership !== null;
}

export function acquireTransportOwnership(
  owner: object,
  purpose: TransportPurpose
): void {
  if (ownership !== null) {
    throw new Error('Waystone transport already occupied');
  }

  ownership = Object.freeze({
    owner,
    purpose
  });
}

// Call only after confirmed resource cleanup.
export function releaseTransportOwnership(
  owner: object
): boolean {
  if (ownership?.owner !== owner) {
    return false;
  }

  ownership = null;

  return true;
}

export function getTransportPurpose():
  TransportPurpose | null {
  return ownership?.purpose ?? null;
}
