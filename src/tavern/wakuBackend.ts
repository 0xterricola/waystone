import type {
  LightNode
} from '@waku/sdk';

import {
  MAX_TAVERN_PAYLOAD,
  TavernCleanupError,
  type TavernTransportBackend,
  type SendOutcome
} from './transport';

import { TAVERN_CONTENT_TOPIC } from './protocol';

export { TAVERN_CONTENT_TOPIC } from './protocol';

export const TAVERN_CLUSTER_ID = 1;
export const TAVERN_SHARD_COUNT = 8;

type WakuSdk = Pick<
  typeof import('@waku/sdk'),
  'createLightNode' | 'Protocols' | 'WakuEvent'
>;

type LoadSdk = () => Promise<WakuSdk>;

export function createWakuBackend(
  loadSdk: LoadSdk = () => import('@waku/sdk')
): TavernTransportBackend {
  return Object.freeze({
    async open(signal, receive, onConnectionLost) {
      signal.throwIfAborted();

      console.info('[Tavern] SDK loading');
      const sdk = await loadSdk();
      console.info('[Tavern] SDK loaded');

      signal.throwIfAborted();

      let node: LightNode | null = null;
      let active = false;
      let stage = 'node creation';
      let startAttempted = false;
      let started = false;
      let subscriptionAttempted = false;
      let monitoring = false;
      let closing: Promise<void> | null = null;

      function connectionLost(): void {
        if (!active) return;

        active = false;
        console.warn('[Tavern] Connection lost');
        onConnectionLost();
      }

      function connectionChanged(
        event: CustomEvent<boolean>
      ): void {
        if (event.detail === false) {
          connectionLost();
        }
      }

      function close(): Promise<void> {
        active = false;

        if (!closing) {
          closing = (async () => {
            if (!node) return;

            const uncertainStartup =
              startAttempted && !started;

            const unexpectedStoppedState =
              started &&
              typeof node.isStarted === 'function' &&
              !node.isStarted();

            try {
              if (monitoring) {
                node.events.removeEventListener(
                  sdk.WakuEvent.Connection,
                  connectionChanged
                );

                monitoring = false;
              }

              if (subscriptionAttempted) {
                node.filter.unsubscribeAll();
              }
            } finally {
              await node.stop();

              if (
                uncertainStartup ||
                unexpectedStoppedState ||
                (
                  node.libp2p &&
                  node.libp2p.status !== 'stopped'
                )
              ) {
                throw new TavernCleanupError([
                  new Error('Waku shutdown not confirmed')
                ]);
              }
            }
          })();
        }

        return closing;
      }

      try {
        console.info('[Tavern] Creating Waku node');
        node = await sdk.createLightNode({
          autoStart: false,
          defaultBootstrap: true,
          discovery: {
            dns: true,
            peerExchange: true,
            peerCache: false
          },
          networkConfig: {
            clusterId: TAVERN_CLUSTER_ID,
            numShardsInCluster: TAVERN_SHARD_COUNT
          }
        });

        signal.throwIfAborted();

        stage = 'node startup';
        console.info('[Tavern] Starting Waku node');
        startAttempted = true;
        await node.start();
        started = true;
        console.info('[Tavern] Waku node started');

        signal.throwIfAborted();

        stage = 'peer discovery';
        console.info('[Tavern] Discovering LightPush and Filter peers');
        await node.waitForPeers([
          sdk.Protocols.LightPush,
          sdk.Protocols.Filter
        ], 15_000);

        signal.throwIfAborted();

        console.info('[Tavern] Required peers discovered');
        stage = 'routing configuration';

        const encoder = node.createEncoder({
          contentTopic: TAVERN_CONTENT_TOPIC,
          ephemeral: true
        });

        const decoder = node.createDecoder({
          contentTopic: TAVERN_CONTENT_TOPIC
        });

        if (
          encoder.contentTopic !== TAVERN_CONTENT_TOPIC ||
          decoder.contentTopic !== TAVERN_CONTENT_TOPIC ||
          encoder.pubsubTopic !== decoder.pubsubTopic ||
          encoder.ephemeral !== true
        ) {
          throw new Error('Invalid Tavern routing');
        }

        stage = 'Filter subscription';
        console.info('[Tavern] Subscribing to Filter');
        subscriptionAttempted = true;

        const subscribed = await node.filter.subscribe(
          decoder,
          message => {
            if (
              !active ||
              message.contentTopic !== TAVERN_CONTENT_TOPIC ||
              message.pubsubTopic !== decoder.pubsubTopic ||
              message.ephemeral !== true ||
              !(message.payload instanceof Uint8Array) ||
              message.payload.byteLength === 0 ||
              message.payload.byteLength > MAX_TAVERN_PAYLOAD
            ) return;

            receive(new Uint8Array(message.payload));
          }
        );

        signal.throwIfAborted();

        if (subscribed !== true) {
          throw new Error('Tavern subscription failed');
        }

        console.info('[Tavern] Filter subscription accepted');
        stage = 'connection validation';

        const connectedNode = node;

        node.events.addEventListener(
          sdk.WakuEvent.Connection,
          connectionChanged
        );

        monitoring = true;

        if (!node.isConnected()) {
          throw new Error(
            'Waku disconnected during initialization'
          );
        }

        active = true;
        console.info('[Tavern] Transport ready');

        return Object.freeze({
          async send(
            payload: Uint8Array,
            sendSignal: AbortSignal
          ): Promise<SendOutcome> {
            sendSignal.throwIfAborted();

            if (!connectedNode.isConnected()) {
              connectionLost();
            }

            if (
              !active ||
              !(payload instanceof Uint8Array) ||
              payload.byteLength === 0 ||
              payload.byteLength > MAX_TAVERN_PAYLOAD
            ) {
              throw new Error('Tavern backend unavailable');
            }

            console.info('[Tavern] LightPush submission');

            const result = await connectedNode.lightPush.send(
              encoder,
              {
                payload: new Uint8Array(payload)
              },
              {
                autoRetry: false,
                maxAttempts: 1
              }
            );

            sendSignal.throwIfAborted();

            console.info(
              '[Tavern] LightPush result:',
              active &&
              Array.isArray(result.successes) &&
              result.successes.length > 0
                ? 'accepted'
                : 'unconfirmed'
            );

            return active &&
              Array.isArray(result.successes) &&
              result.successes.length > 0
                ? 'accepted'
                : 'unknown';
          },

          close
        });
      } catch (error) {
        console.warn(
          '[Tavern] Startup ended at:',
          stage,
          signal.aborted ? 'aborted' : 'failed'
        );

        try {
          await close();
        } catch (cleanupError) {
          throw new TavernCleanupError([
            error,
            cleanupError
          ]);
        }

        throw error;
      }
    }
  } satisfies TavernTransportBackend);
}
