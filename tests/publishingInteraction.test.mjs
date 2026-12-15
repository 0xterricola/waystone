import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: ['src/ui/publishingInteraction.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  capturePublishingInteraction,
  isPublishingInteractionCurrent,
  canPublishToInteractionTarget
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

function fixture() {
  return {
    context: {
      network: 'hypersnap',
      phase: 'active',
      connected: true,
      actor: '21024',
      authorization: Object.freeze({})
    },
    target: {
      network: 'hypersnap',
      fid: 4167,
      hash: '0x' + 'ab'.repeat(20)
    }
  };
}

test('interaction authority snapshots the exact network and target',
  () => {
    const { context, target } = fixture();

    const binding = capturePublishingInteraction(
      context, target
    );

    assert.ok(Object.isFrozen(binding));
    assert.ok(Object.isFrozen(binding.target));

    assert.equal(binding.actor, context.actor);
    assert.equal(binding.authorization, context.authorization);

    assert.deepEqual(binding.target, {
      network: 'hypersnap',
      fid: '4167',
      hash: target.hash
    });

    assert.equal(
      isPublishingInteractionCurrent(
        binding, context, target
      ),
      true
    );

    assert.equal(
      canPublishToInteractionTarget(binding),
      true
    );
  }
);

test('interaction authority rejects replacement authorization',
  () => {
    const { context, target } = fixture();

    const binding = capturePublishingInteraction(
      context, target
    );

    assert.equal(
      isPublishingInteractionCurrent(
        binding,
        { ...context, authorization: {} },
        target
      ),
      false
    );
  }
);

test('interaction authority rejects actor replacement',
  () => {
    const { context, target } = fixture();

    const binding = capturePublishingInteraction(
      context, target
    );

    assert.equal(
      isPublishingInteractionCurrent(
        binding,
        { ...context, actor: '12345' },
        target
      ),
      false
    );
  }
);

test('interaction authority rejects network changes',
  () => {
    const { context, target } = fixture();

    const binding = capturePublishingInteraction(
      context, target
    );

    assert.equal(
      isPublishingInteractionCurrent(
        binding,
        { ...context, network: 'farcaster' },
        target
      ),
      false
    );

    assert.equal(
      isPublishingInteractionCurrent(
        binding,
        context,
        { ...target, network: 'farcaster' }
      ),
      false
    );
  }
);

test('interaction authority rejects mutated target identity',
  () => {
    const { context, target } = fixture();

    const binding = capturePublishingInteraction(
      context, target
    );

    target.fid = 12345;

    assert.equal(
      isPublishingInteractionCurrent(
        binding, context, target
      ),
      false
    );

    target.fid = 4167;
    target.hash = '0x' + 'cd'.repeat(20);

    assert.equal(
      isPublishingInteractionCurrent(
        binding, context, target
      ),
      false
    );
  }
);

test('interaction authority rejects inactive or disconnected sessions',
  () => {
    const { context, target } = fixture();

    const binding = capturePublishingInteraction(
      context, target
    );

    for (const changed of [
      { phase: 'uncertain' },
      { phase: 'closed' },
      { phase: 'revoking' },
      { connected: false },
      { authorization: null }
    ]) {
      assert.equal(
        isPublishingInteractionCurrent(
          binding,
          { ...context, ...changed },
          target
        ),
        false
      );
    }
  }
);

test('foreign target cannot authorize social mutations',
  () => {
    const { context, target } = fixture();

    const foreign = {
      ...target,
      network: 'farcaster'
    };

    const binding = capturePublishingInteraction(
      context, foreign
    );

    // Original composition does not target a cast.
    assert.equal(
      isPublishingInteractionCurrent(
        binding, context, foreign
      ),
      true
    );

    assert.equal(
      canPublishToInteractionTarget(binding),
      false
    );
  }
);

test('empty interaction permits only target-independent composition',
  () => {
    const { context, target } = fixture();

    const binding = capturePublishingInteraction(
      context, null
    );

    assert.equal(
      isPublishingInteractionCurrent(
        binding, context, null
      ),
      true
    );

    assert.equal(
      canPublishToInteractionTarget(binding),
      false
    );

    assert.equal(
      isPublishingInteractionCurrent(
        binding, context, target
      ),
      false
    );
  }
);

test('malformed interaction identities fail closed',
  () => {
    const { context, target } = fixture();

    for (const invalid of [
      { ...target, fid: 0 },
      { ...target, fid: Number.MAX_SAFE_INTEGER + 1 },
      { ...target, hash: 'invalid' },
      { ...target, network: 'unknown' }
    ]) {
      assert.equal(
        capturePublishingInteraction(
          context, invalid
        ),
        null
      );
    }

    for (const actor of [
      '0', '01', '18446744073709551616'
    ]) {
      assert.equal(
        capturePublishingInteraction(
          { ...context, actor },
          target
        ),
        null
      );
    }
  }
);
