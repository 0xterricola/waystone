import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { renderToStaticMarkup } from 'react-dom/server';

const compiled = await build({
  entryPoints: [
    'src/ui/PublishingNetworkSelector.tsx'
  ],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  jsx: 'automatic',
  write: false,
  logLevel: 'silent'
});

const {
  PublishingNetworkSelector,
  shouldShowHypersnapPublishing
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const unselected = {
  kind: 'unselected'
};

const blocked = {
  kind: 'blocked',
  network: 'farcaster',
  reason: 'native-release-gates'
};

const ready = {
  kind: 'ready',
  network: 'hypersnap',
  fid: '21024',
  session: {
    identity: {
      network: 'hypersnap',
      fid: '21024'
    },
    expiresAt: 1800000000000
  }
};

function render(selection) {
  return renderToStaticMarkup(
    PublishingNetworkSelector({
      selection,

      onSelect() {
        throw new Error('Unexpected selection during render');
      }
    })
  );
}

test('network selector presents both explicit choices',
  () => {
    const html = render(unselected);

    assert.match(html, /Publishing Network/);
    assert.match(html, /Hypersnap/);
    assert.match(html, /Farcaster \(blocked\)/);
    assert.match(html, /Select a publishing network/);

    assert.equal(
      [...html.matchAll(/aria-pressed="false"/g)].length,
      2
    );

    assert.equal(
      shouldShowHypersnapPublishing(
        unselected, 'disabled', null
      ),
      false
    );
  }
);

test('network selector exposes the Farcaster release blocker',
  () => {
    const html = render(blocked);

    assert.match(
      html,
      /Farcaster publishing is not yet available/
    );

    assert.match(html, /Native browser submission/);

    assert.match(
      html,
      /aria-pressed="true"[^>]*disabled=""/
    );

    assert.equal(
      shouldShowHypersnapPublishing(
        blocked, 'disabled', null
      ),
      false
    );
  }
);

test('network selector displays the exact selected Hypersnap actor',
  () => {
    const html = render(ready);

    assert.match(
      html, /Hypersnap selected · FID 21024/
    );

    assert.equal(
      shouldShowHypersnapPublishing(
        ready, 'disabled', null
      ),
      true
    );
  }
);

test('network selector requires connection and explicit reselection',
  () => {
    for (const [kind, expected] of [
      ['connect', /Connect your Hypersnap identity/],
      ['reselect', /Identity changed/]
    ]) {
      const selection = {
        kind, network: 'hypersnap'
      };

      assert.match(render(selection), expected);

      assert.equal(
        shouldShowHypersnapPublishing(
          selection, 'disabled', null
        ),
        false
      );
    }
  }
);

test('network selector never hides pending operations or recovery',
  () => {
    for (const selection of [
      blocked,
      unselected,
      {
        kind: 'reselect',
        network: 'hypersnap'
      }
    ]) {
      for (const phase of [
        'authorizing',
        'registering',
        'active',
        'uncertain',
        'revoking'
      ]) {
        assert.equal(
          shouldShowHypersnapPublishing(
            selection, phase, null
          ),
          true
        );
      }

      assert.equal(
        shouldShowHypersnapPublishing(
          selection, 'disabled', 'authorize'
        ),
        true
      );

      assert.equal(
        shouldShowHypersnapPublishing(
          selection, 'closed', null
        ),
        false
      );
    }
  }
);
