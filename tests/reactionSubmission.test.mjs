import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL(
    '../src/protocol/reactionSubmission.ts',
    import.meta.url
  ),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const { createReactionSubmission } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const bytes = Uint8Array.of(1, 2, 3);
const signal = () => new AbortController().signal;

test('submission uses one fixed Hypersnap endpoint', async () => {
  const calls = [];

  const api = createReactionSubmission(async (url, init) => {
    calls.push({ url, init });
    return new Response('{}', { status: 200 });
  });

  assert.deepEqual(
    await api.submit(bytes, signal()),
    { status: 'accepted', httpStatus: 200 }
  );

  assert.equal(calls.length, 1);

  const { url, init } = calls[0];

  assert.equal(
    url,
    'https://haatz.quilibrium.com/v1/submitMessage'
  );

  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Content-Type'],
    'application/octet-stream');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.redirect, 'error');
  assert.equal(init.cache, 'no-store');
  assert.equal(init.referrerPolicy, 'no-referrer');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(init.body, bytes);
  assert.notEqual(init.body, bytes);
});

test('caller mutation cannot change submission body', async () => {
  const original = Uint8Array.of(1, 2, 3);
  let body;

  const api = createReactionSubmission(async (_, init) => {
    body = init.body;
    return new Response('{}');
  });

  const pending = api.submit(original, signal());
  original.fill(0);

  await pending;

  assert.deepEqual(body, Uint8Array.of(1, 2, 3));
});

test('explicit client rejection is reported', async () => {
  for (const status of [
    400, 401, 403, 404, 413, 415, 422
  ]) {
    const api = createReactionSubmission(async () =>
      new Response('{}', { status })
    );

    assert.deepEqual(
      await api.submit(bytes, signal()),
      { status: 'rejected', httpStatus: status }
    );
  }
});

test('ambiguous HTTP outcomes never retry', async () => {
  for (const status of [
    408, 409, 429, 500, 502, 503, 504
  ]) {
    let calls = 0;

    const api = createReactionSubmission(async () => {
      calls++;
      return new Response('{}', { status });
    });

    assert.deepEqual(
      await api.submit(bytes, signal()),
      { status: 'unknown', httpStatus: status }
    );

    assert.equal(calls, 1);
  }
});

test('transport failure returns unknown without retry', async () => {
  let calls = 0;

  const api = createReactionSubmission(async () => {
    calls++;
    throw new TypeError('Network failure');
  });

  assert.deepEqual(
    await api.submit(bytes, signal()),
    { status: 'unknown' }
  );

  assert.equal(calls, 1);
});

test('pre-aborted submission performs no requests', async () => {
  let calls = 0;

  const api = createReactionSubmission(async () => {
    calls++;
    return new Response('{}');
  });

  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    api.submit(bytes, controller.signal)
  );

  assert.equal(calls, 0);
});

test('abort after dispatch preserves ambiguous outcome', async () => {
  const controller = new AbortController();

  const api = createReactionSubmission(async () => {
    controller.abort();
    return new Response('{}');
  });

  assert.deepEqual(
    await api.submit(bytes, controller.signal),
    { status: 'unknown' }
  );
});

test('invalid envelopes perform no requests', async () => {
  let calls = 0;

  const api = createReactionSubmission(async () => {
    calls++;
    return new Response('{}');
  });

  for (const input of [
    null,
    'invalid',
    new Uint8Array(0),
    new Uint8Array(16385)
  ]) {
    await assert.rejects(
      api.submit(input, signal()),
      /envelope length/
    );
  }

  assert.equal(calls, 0);
});

test('submission response bodies are discarded', async () => {
  let cancelled = false;

  const api = createReactionSubmission(async () =>
    new Response(new ReadableStream({
      cancel() {
        cancelled = true;
      }
    }))
  );

  await api.submit(bytes, signal());

  assert.equal(cancelled, true);
});
