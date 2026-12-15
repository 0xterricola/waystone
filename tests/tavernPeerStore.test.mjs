import { test } from 'node:test';
import assert from 'node:assert/strict';

import { generateKeyPair } from '@libp2p/crypto/keys';
import { peerIdFromPrivateKey } from '@libp2p/peer-id';
import { PeerRecord, RecordEnvelope } from '@libp2p/peer-record';
import { persistentPeerStore } from '@libp2p/peer-store';
import { defaultLogger } from '@libp2p/logger';
import { multiaddr } from '@multiformats/multiaddr';
import { MemoryDatastore } from 'datastore-core/memory';
import { TypedEventEmitter } from 'main-event';

async function fixture() {
  const local = await generateKeyPair('Ed25519');
  const first = await generateKeyPair('Ed25519');
  const second = await generateKeyPair('Ed25519');

  const store = persistentPeerStore({
    peerId: peerIdFromPrivateKey(local),
    datastore: new MemoryDatastore(),
    events: new TypedEventEmitter(),
    logger: defaultLogger()
  });

  return {
    store,
    first,
    second,
    firstId: peerIdFromPrivateKey(first),
    secondId: peerIdFromPrivateKey(second)
  };
}

async function record(key, identity, seq, port) {
  const envelope = await RecordEnvelope.seal(
    new PeerRecord({
      peerId: identity,
      seqNumber: seq,
      multiaddrs: [
        multiaddr(`/ip4/127.0.0.1/tcp/${port}`)
      ]
    }),
    key
  );

  return envelope.marshal();
}

test('Tavern peer-store accepts correctly bound records', async () => {
  const { store, first, firstId } = await fixture();

  const valid = await record(first, firstId, 1n, 8001);

  assert.equal(
    await store.consumePeerRecord(valid),
    true
  );

  assert.equal(await store.has(firstId), true);
});

test('Tavern peer-store rejects mismatched signing identities', async () => {
  const { store, first, firstId, secondId } =
    await fixture();

  const invalid = await record(
    first, secondId, 1n, 8002
  );

  assert.equal(
    await store.consumePeerRecord(invalid),
    false
  );

  assert.equal(await store.has(secondId), false);
});

test('Tavern peer-store preserves previously certified records', async () => {
  const { store, first, firstId, second } =
    await fixture();

  const valid = await record(first, firstId, 1n, 8001);

  assert.equal(
    await store.consumePeerRecord(valid),
    true
  );

  const invalid = await record(
    second, firstId, 2n, 8002
  );

  assert.equal(
    await store.consumePeerRecord(invalid),
    false
  );

  const retained = await store.get(firstId);

  assert.deepEqual(
    retained.peerRecordEnvelope,
    valid
  );

  assert.deepEqual(
    retained.addresses.map(address => ({
      address: address.multiaddr.toString(),
      certified: address.isCertified
    })),
    [{
      address: '/ip4/127.0.0.1/tcp/8001',
      certified: true
    }]
  );
});
