import {
  createLogosBackend
} from '../tavern/logosBackend';

import type {
  LogosExperiment
} from '../tavern/logosExperiment';

import {
  WORLD_CONTENT_TOPIC
} from './protocol';

import {
  createWorldTransport
} from './transport';

export function createWorldLogosTransport(
  config: LogosExperiment
) {
  if (!import.meta.env.DEV) {
    throw new Error(
      'Native World transport is experimental'
    );
  }

  return createWorldTransport(
    createLogosBackend(
      config,
      WORLD_CONTENT_TOPIC
    )
  );
}
