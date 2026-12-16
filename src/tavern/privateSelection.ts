import {
  sameBinding,
  type PrivateSessionBinding
} from './privateKeys';

import type {
  PrivateHistoryMessage
} from './privateInbox';

export function privateSessionId(
  binding: PrivateSessionBinding
): string {
  return JSON.stringify([
    binding.network,
    binding.fid,
    binding.joinId,
    binding.credentialDigest,
    binding.encryptionPublicKey
  ]);
}

export function selectPrivatePeer<
  T extends PrivateSessionBinding
>(
  peers: readonly T[],
  selection: string
): T | null {
  if (!selection) return null;

  return peers.find(peer =>
    privateSessionId(peer) === selection
  ) ?? null;
}

export function privateThread(
  messages: readonly PrivateHistoryMessage[],
  own: PrivateSessionBinding | null,
  peer: PrivateSessionBinding | null
): readonly PrivateHistoryMessage[] {
  if (!own || !peer) return Object.freeze([]);

  return Object.freeze(
    messages.filter(message =>
      (
        sameBinding(message.sender, own) &&
        sameBinding(message.recipient, peer)
      ) ||
      (
        sameBinding(message.sender, peer) &&
        sameBinding(message.recipient, own)
      )
    )
  );
}
