import {
  signerNoncePath,
  parseSignerNonces,
  requireNonceAgreement,
  parseConfirmedSigner,
  type ExpectedSigner,
  type ConfirmedSigner,
  type SignerNonces
} from './reactionSignerState';

import { readRegistryResponse } from './hypersnapRegistry';

const NODES = Object.freeze([
  'https://haatz.quilibrium.com',
  'https://hypersnap.imgnai.com'
] as const);

type Transport = typeof fetch;

export function createReactionSignerApi(
  transport: Transport = fetch
) {
  async function read(
    node: typeof NODES[number],
    path: string,
    signal: AbortSignal,
    allowAbsent = false
  ): Promise<unknown> {
    signal.throwIfAborted();

    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(20000)
    ]);

    const response = await transport(node + path, {
      method: 'GET',
      signal: requestSignal,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: {
        Accept: 'application/json'
      }
    });

    requestSignal.throwIfAborted();

    if (allowAbsent && response.status === 400) {
      const payload = await readRegistryResponse(
        response, requestSignal
      );

      if (
        payload &&
        typeof payload === 'object' &&
        !Array.isArray(payload)
      ) {
        const data = payload as Record<string, unknown>;

        if (
          data.error === 'Failed to get signer' &&
          typeof data.error_detail === 'string' &&
          data.error_detail.startsWith(
            'status: NotFound, message: "Active signer not found",'
          )
        ) {
          return null;
        }
      }

      throw new Error('Unrecognized signer absence response');
    }

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(
        `Signer API unavailable: HTTP ${response.status}`
      );
    }

    const payload = await readRegistryResponse(
      response, requestSignal
    );

    if (allowAbsent && (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload)
    )) {
      throw new Error('Invalid signer lookup response');
    }

    return payload;
  }

  async function getNonces(
    fid: string,
    signal: AbortSignal
  ): Promise<SignerNonces> {
    const path = signerNoncePath(fid);

    const [a, b] = await Promise.all(
      NODES.map(async node =>
        parseSignerNonces(
          await read(node, path, signal), fid
        )
      )
    );

    signal.throwIfAborted();

    return requireNonceAgreement(a, b);
  }

  async function confirmSigner(
    expected: ExpectedSigner,
    signal: AbortSignal
  ): Promise<ConfirmedSigner> {
    const snapshot = { ...expected };

    signerNoncePath(snapshot.fid);

    if (!/^0x[0-9a-f]{64}$/.test(snapshot.publicKey)) {
      throw new Error('Invalid signer public key');
    }

    if (!Number.isInteger(snapshot.nonce) ||
        snapshot.nonce <= 0 ||
        snapshot.nonce > 4294967295) {
      throw new Error('Invalid expected signer nonce');
    }

    const path =
      `/v1/signer?fid=${snapshot.fid}` +
      `&signer=${snapshot.publicKey}`;

    const payloads = await Promise.all(
      NODES.map(node => read(node, path, signal))
    );

    signal.throwIfAborted();

    const now = Math.floor(Date.now() / 1000);

    const [a, b] = payloads.map(payload =>
      parseConfirmedSigner(payload, snapshot, now)
    );

    if (a.addedAt !== b.addedAt) {
      throw new Error('Conflicting signer registration');
    }

    return {
      ...a,
      lastUsedAt: Math.min(a.lastUsedAt, b.lastUsedAt),
      expiresAt: Math.min(a.expiresAt, b.expiresAt)
    };
  }

  async function confirmSignerAbsent(
    fid: string,
    publicKey: string,
    signal: AbortSignal
  ): Promise<boolean> {
    signerNoncePath(fid);

    if (!/^0x[0-9a-f]{64}$/.test(publicKey)) {
      throw new Error('Invalid signer public key');
    }

    const path =
      `/v1/signer?fid=${fid}&signer=${publicKey}`;

    const results = await Promise.all(
      NODES.map(node =>
        read(node, path, signal, true)
      )
    );

    signal.throwIfAborted();

    return results.every(result => result === null);
  }

  return Object.freeze({
    getNonces,
    confirmSigner,
    confirmSignerAbsent
  });
}
