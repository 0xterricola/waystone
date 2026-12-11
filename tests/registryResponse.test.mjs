import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function compile(source) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  });

  return 'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64');
}

function read(name) {
  return readFileSync(
    new URL(`../src/auth/${name}.ts`, import.meta.url),
    'utf8'
  );
}

const identityUrl = compile(read('identity'));

const source = read('hypersnapRegistry').replace(
  "'./identity'",
  JSON.stringify(identityUrl)
);

const {
  readRegistryResponse,
  MAX_REGISTRY_RESPONSE_BYTES: LIMIT
} = await import(compile(source));

const encoder = new TextEncoder();

function parse(response, signal = new AbortController().signal) {
  return readRegistryResponse(response, signal);
}

function jsonOfSize(bytes) {
  return '"' + 'a'.repeat(bytes - 2) + '"';
}

test('accept valid registry JSON', async () => {
  const record = {
    fid: '4294967296',
    custodyAddress: '0x' + '1'.repeat(40)
  };

  assert.deepEqual(
    await parse(new Response(JSON.stringify(record))),
    record
  );
});

test('accept exact byte limit', async () => {
  const result = await parse(
    new Response(jsonOfSize(LIMIT))
  );

  assert.equal(result.length, LIMIT - 2);
});

test('reject oversized declared content length', async () => {
  await assert.rejects(
    parse(new Response('{}', {
      headers: {
        'content-length': String(LIMIT + 1)
      }
    })),
    /Registry response too large/
  );
});

test('reject oversized body despite misleading header', async () => {
  await assert.rejects(
    parse(new Response(jsonOfSize(LIMIT + 1), {
      headers: { 'content-length': '2' }
    })),
    /Registry response too large/
  );
});

test('reject oversized chunked response and cancel stream',
  async () => {
    let cancelled = false;

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(LIMIT));
        controller.enqueue(new Uint8Array(1));
      },
      cancel() {
        cancelled = true;
      }
    });

    await assert.rejects(
      parse(new Response(stream)),
      /Registry response too large/
    );

    assert.equal(cancelled, true);
  }
);

test('reject oversized HTTP error response', async () => {
  await assert.rejects(
    parse(new Response(jsonOfSize(LIMIT + 1), {
      status: 400
    })),
    /Registry response too large/
  );
});

test('count UTF-8 bytes rather than characters', async () => {
  const text = '"' + 'é'.repeat(LIMIT / 2) + '"';

  assert.ok(text.length < LIMIT);
  assert.ok(encoder.encode(text).length > LIMIT);

  await assert.rejects(
    parse(new Response(text)),
    /Registry response too large/
  );
});

test('reject malformed JSON', async () => {
  await assert.rejects(
    parse(new Response('{"fid":')),
    SyntaxError
  );
});

test('reject invalid UTF-8', async () => {
  await assert.rejects(
    parse(new Response(new Uint8Array([0xff, 0xfe]))),
    TypeError
  );
});

test('reject missing response body', async () => {
  await assert.rejects(
    parse(new Response(null)),
    /Missing registry response body/
  );
});

test('reject pre-cancelled request', async () => {
  const controller = new AbortController();

  controller.abort();

  await assert.rejects(
    parse(new Response('{}'), controller.signal),
    { name: 'AbortError' }
  );
});
