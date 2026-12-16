import { yamux } from '@chainsafe/libp2p-yamux';
import { multiaddr } from '@multiformats/multiaddr';
import type { LightNode } from '@waku/sdk';

import { createWakuBackend } from './wakuBackend';
import { TAVERN_CONTENT_TOPIC } from './protocol';
import type { LogosExperiment } from './logosExperiment';

export function createLogosBackend(
  config: LogosExperiment,
  contentTopic: string = TAVERN_CONTENT_TOPIC
) {
  type Connection = Awaited<
    ReturnType<LightNode['libp2p']['dial']>
  >;

  let original: Connection | undefined;

  return createWakuBackend(undefined, {
    config,

    muxer: {
      streamMuxers: [yamux()]
    },

    async dial(node, address) {
      original = await node.libp2p.dial(multiaddr(address));

      if (
        original.remotePeer.toString() !==
        address.substring(address.lastIndexOf('/') + 1)
      ) {
        throw new Error('Logos remote identity mismatch');
      }

      if (original.status !== 'open') {
        throw new Error('Logos connection not open');
      }
    },

    async ready(node, signal) {
      const deadline = performance.now() + 10_000;

      while (performance.now() < deadline) {
        signal.throwIfAborted();

        if (
          !original ||
          original.status !== 'open' ||
          !node.libp2p.getConnections().includes(original)
        ) {
          throw new Error('Original Logos connection lost');
        }

        const peer = await node.libp2p.peerStore.get(
          original.remotePeer
        );

        signal.throwIfAborted();

        if (
          peer.metadata.get('shardInfo')?.length &&
          peer.protocols.includes(
            '/vac/waku/filter-subscribe/2.0.0-beta1'
          ) &&
          peer.protocols.includes(
            '/vac/waku/lightpush/3.0.0'
          ) &&
          node.isConnected()
        ) {
          return;
        }

        await new Promise(resolve => setTimeout(resolve, 50));
      }

      throw new Error('Logos metadata readiness deadline exceeded');
    },

    connected(node) {
      return !!original &&
        original.status === 'open' &&
        node.libp2p.getConnections().includes(original) &&
        node.isConnected();
    }
  }, contentTopic);
}
