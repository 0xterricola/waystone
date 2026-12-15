export interface LogosExperiment {
  readonly address: string;
  readonly clusterId: 42;
  readonly shardCount: 8;
}

export function resolveLogosExperiment(
  development: boolean,
  address: unknown
): LogosExperiment | null {
  if (!development) return null;

  if (address === undefined || address === '') {
    return null;
  }

  if (
    typeof address !== 'string' ||
    !/^\/(?:dns4\/localhost|ip4\/127\.0\.0\.1)\/tcp\/18000\/wss\/p2p\/[1-9A-HJ-NP-Za-km-z]{32,100}$/.test(address)
  ) {
    throw new Error('Invalid experimental Logos endpoint');
  }

  return Object.freeze({
    address,
    clusterId: 42,
    shardCount: 8
  });
}
