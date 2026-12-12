import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(
    new URL('../src/protocol/reactionMessage.ts', import.meta.url),
    'utf8'
  ),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  }
);

const {
  encodeReactionMessageData,
  encodeLikeMessageData
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const intent = {
  fid: '21024',
  targetFid: '4167',
  targetHash: '0x' + 'ab'.repeat(20),
  operation: 'add',
  timestamp: 187602731
};

function readVarint(data, offset) {
  let value = 0n;
  let shift = 0n;

  while (offset < data.length) {
    const byte = data[offset++];

    value |= BigInt(byte & 127) << shift;

    if (!(byte & 128)) return [value, offset];

    shift += 7n;

    if (shift > 63n) {
      throw new Error('Invalid test varint');
    }
  }

  throw new Error('Truncated test varint');
}

function decode(data) {
  const fields = new Map();
  let offset = 0;

  while (offset < data.length) {
    let tag;

    [tag, offset] = readVarint(data, offset);

    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);

    assert.equal(fields.has(field), false);

    if (wire === 0) {
      let value;

      [value, offset] = readVarint(data, offset);

      fields.set(field, value);
    } else if (wire === 2) {
      let length;

      [length, offset] = readVarint(data, offset);

      const end = offset + Number(length);

      assert.ok(end <= data.length);

      fields.set(field, data.slice(offset, end));

      offset = end;
    } else {
      throw new Error('Unexpected wire type');
    }
  }

  return fields;
}

for (const kind of ['like', 'recast']) {
  for (const operation of ['add', 'remove']) {
    test(`${kind} ${operation} has exact wire fields`, () => {
      const message = decode(
        encodeReactionMessageData(
          { ...intent, operation },
          kind
        )
      );

      assert.equal(
        message.get(1),
        operation === 'add' ? 3n : 4n
      );

      assert.equal(message.get(2), 21024n);
      assert.equal(message.get(3), 187602731n);
      assert.equal(message.get(4), 1n);

      const body = decode(message.get(7));

      assert.equal(
        body.get(1),
        kind === 'like' ? 1n : 2n
      );

      const target = decode(body.get(2));

      assert.equal(target.get(1), 4167n);

      assert.equal(
        Buffer.from(target.get(2)).toString('hex'),
        'ab'.repeat(20)
      );
    });
  }
}

test('legacy like encoder retains exact bytes', () => {
  assert.deepEqual(
    encodeLikeMessageData(intent),
    encodeReactionMessageData(intent, 'like')
  );
});

test('reaction kinds produce distinct messages', () => {
  assert.notDeepEqual(
    encodeReactionMessageData(intent, 'like'),
    encodeReactionMessageData(intent, 'recast')
  );
});

test('unsupported reaction kinds fail closed', () => {
  for (const kind of [
    '', 'reply', 'LIKE', 2, null, undefined
  ]) {
    assert.throws(
      () => encodeReactionMessageData(intent, kind),
      /Invalid reaction kind/
    );
  }
});

test('recast preserves uint64 precision', () => {
  const message = decode(
    encodeReactionMessageData({
      ...intent,
      fid: '18446744073709551615',
      targetFid: '4294967296'
    }, 'recast')
  );

  assert.equal(
    message.get(2),
    18446744073709551615n
  );

  const target = decode(
    decode(message.get(7)).get(2)
  );

  assert.equal(target.get(1), 4294967296n);
});
