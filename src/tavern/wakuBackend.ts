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
import { WORLD_CONTENT_TOPIC } from '../world/protocol';
import type { LogosExperiment } from './logosExperiment';

type ExperimentalTransport = Readonly<{
  config: LogosExperiment;
  muxer: NonNullable<
    Parameters<WakuSdk['createLightNode']>[0]
  >['libp2p'];
  dial: (node: LightNode, address: string) => Promise<void>;
  ready: (node: LightNode, signal: AbortSignal) => Promise<void>;
  connected: (node: LightNode) => boolean;
}>;

async function boundedShutdown(
  operation: Promise<void>
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(
          new TavernCleanupError([
            new Error('Waku shutdown deadline exceeded')
          ])
        ), 5_000);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export { TAVERN_CONTENT_TOPIC } from './protocol';

export const TAVERN_CLUSTER_ID = 1;
export const TAVERN_SHARD_COUNT = 8;

type WakuSdk = Pick<
  typeof import('@waku/sdk'),
  'createLightNode' | 'Protocols' | 'WakuEvent'
>;

type LoadSdk = () => Promise<WakuSdk>;

export function createWakuBackend(
  loadSdk: LoadSdk = () => import('@waku/sdk'),
  experiment?: ExperimentalTransport,
  contentTopic: string = TAVERN_CONTENT_TOPIC
): TavernTransportBackend {
  if (
    contentTopic !== TAVERN_CONTENT_TOPIC &&
    !(
      import.meta.env.DEV &&
      experiment &&
      contentTopic === WORLD_CONTENT_TOPIC
    )
  ) {
    throw new Error('Unsupported Waystone content topic');
  }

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
              await boundedShutdown(node.stop());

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
          defaultBootstrap: !experiment,
          discovery: {
            dns: !experiment,
            peerExchange: !experiment,
            peerCache: false
          },
          networkConfig: {
            clusterId: experiment?.config.clusterId ?? TAVERN_CLUSTER_ID,
            numShardsInCluster:
              experiment?.config.shardCount ?? TAVERN_SHARD_COUNT
          },
          ...(experiment ? { libp2p: experiment.muxer } : {})
        });

        signal.throwIfAborted();

        stage = 'node startup';
        console.info('[Tavern] Starting Waku node');
        startAttempted = true;
        await node.start();
        started = true;
        console.info('[Tavern] Waku node started');

        signal.throwIfAborted();

        if (experiment) {
          stage = 'explicit Logos dial';
          await experiment.dial(node, experiment.config.address);
          signal.throwIfAborted();
        }

        stage = 'peer discovery';
        console.info('[Tavern] Discovering LightPush and Filter peers');
        await node.waitForPeers([
          sdk.Protocols.LightPush,
          sdk.Protocols.Filter
        ], 15_000);

        signal.throwIfAborted();

        if (experiment) {
          stage = 'Logos metadata readiness';
          await experiment.ready(node, signal);
          signal.throwIfAborted();
        }

        console.info('[Tavern] Required peers discovered');
        stage = 'routing configuration';

        const encoder = node.createEncoder({
          contentTopic,
          ephemeral: true
        });

        const decoder = node.createDecoder({
          contentTopic
        });

        if (
          encoder.contentTopic !== contentTopic ||
          decoder.contentTopic !== contentTopic ||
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
              message.contentTopic !== contentTopic ||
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

        if (
          !node.isConnected() ||
          (experiment && !experiment.connected(node))
        ) {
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

            if (
              !connectedNode.isConnected() ||
              (experiment && !experiment.connected(connectedNode))
            ) {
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

            if (
              experiment &&
              !experiment.connected(connectedNode)
            ) {
              connectionLost();
            }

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
