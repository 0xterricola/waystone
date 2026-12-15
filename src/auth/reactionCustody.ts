import {
  decodeFunctionResult,
  encodeFunctionData,
  parseAbi
} from 'viem';

import {
  parseCustodyRecord,
  requireRegistryAgreement,
  readRegistryResponse,
  type CustodyRecord
} from './hypersnapRegistry';

import { identityId } from './identity';

const HYPERSNAP_NODES = Object.freeze([
  'https://haatz.quilibrium.com',
  'https://hypersnap.imgnai.com'
] as const);

const FARCASTER_NODES = Object.freeze([
  'https://snap.farcaster.xyz:3381',
  'https://crackle.farcaster.xyz:3381'
] as const);

const RPC = 'https://mainnet.optimism.io';

const ID_REGISTRY =
  '0x00000000Fc6c5F01Fc30151999387Bb99A9f489b';

const ABI = parseAbi([
  'function custodyOf(uint256 fid) view returns (address)'
]);

const FIRST_NATIVE_FID = 4294967296n;

function createNetworkCustodyVerifier(
  network: 'hypersnap' | 'farcaster',
  transport: typeof fetch
) {
  const nodes = network === 'farcaster'
    ? FARCASTER_NODES
    : HYPERSNAP_NODES;
  async function read(
    url: string,
    signal: AbortSignal,
    body?: string
  ): Promise<unknown> {
    signal.throwIfAborted();

    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(20000)
    ]);

    const response = await transport(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined
        ? { Accept: 'application/json' }
        : { 'Content-Type': 'application/json' },
      body,
      signal: requestSignal,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    });

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(
        `Custody lookup unavailable: HTTP ${response.status}`
      );
    }

    const payload = await readRegistryResponse(
      response, requestSignal
    );

    requestSignal.throwIfAborted();

    return payload;
  }

  async function rpc(
    method: string,
    params: unknown[],
    signal: AbortSignal
  ): Promise<string> {
    const payload = await read(
      RPC,
      signal,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params
      })
    );

    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload)
    ) {
      throw new Error('Invalid custody RPC response');
    }

    const data = payload as Record<string, unknown>;

    if (
      data.jsonrpc !== '2.0' ||
      data.id !== 1 ||
      'error' in data ||
      typeof data.result !== 'string' ||
      !/^0x[0-9a-fA-F]+$/.test(data.result)
    ) {
      throw new Error('Invalid custody RPC result');
    }

    return data.result;
  }

  async function verify(
    fid: string,
    address: string,
    signal: AbortSignal
  ): Promise<CustodyRecord> {
    signal.throwIfAborted();

    if (typeof fid !== 'string') {
      throw new Error('Invalid custody FID');
    }

    identityId({ network, fid });

    if (
      typeof address !== 'string' ||
      !/^0x[0-9a-fA-F]{40}$/.test(address) ||
      /^0x0{40}$/i.test(address)
    ) {
      throw new Error('Invalid expected custody address');
    }

    const custody = address.toLowerCase();
    const account = BigInt(fid);

    const kind =
      network === 'hypersnap' &&
      account >= FIRST_NATIVE_FID
        ? 'native'
        : 'legacy';

    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(45000)
    ]);

    const path = kind === 'native'
      ? `/v1/nativeAccount?fid=${fid}`
      : `/v1/onChainIdRegistryEventByAddress?address=${custody}`;

    const records = await Promise.all(
      nodes.map(async node =>
        parseCustodyRecord(
          kind,
          await read(node + path, requestSignal),
          custody
        )
      )
    );

    const agreed = requireRegistryAgreement(records);

    if (agreed.fid !== fid) {
      throw new Error('Custody FID mismatch');
    }

    if (kind === 'legacy') {
      const chainId = await rpc(
        'eth_chainId', [], requestSignal
      );

      if (chainId !== '0xa') {
        throw new Error('Unexpected custody RPC chain');
      }

      const result = await rpc(
        'eth_call',
        [{
          to: ID_REGISTRY,
          data: encodeFunctionData({
            abi: ABI,
            functionName: 'custodyOf',
            args: [account]
          })
        }, 'latest'],
        requestSignal
      );

      if (!/^0x0{24}[0-9a-fA-F]{40}$/.test(result)) {
        throw new Error('Invalid custodyOf return value');
      }

      const current = decodeFunctionResult({
        abi: ABI,
        functionName: 'custodyOf',
        data: result as `0x${string}`
      });

      if (current.toLowerCase() !== custody) {
        throw new Error('Current on-chain custody mismatch');
      }
    }

    requestSignal.throwIfAborted();

    return agreed;
  }

  return Object.freeze({ verify });
}

export function createReactionCustodyVerifier(
  transport: typeof fetch = fetch
) {
  return createNetworkCustodyVerifier(
    'hypersnap', transport
  );
}

export function createFarcasterCustodyVerifier(
  transport: typeof fetch = fetch
) {
  return createNetworkCustodyVerifier(
    'farcaster', transport
  );
}
