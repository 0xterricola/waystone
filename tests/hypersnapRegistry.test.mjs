import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function compile(path) {
  return ts.transpileModule(
    readFileSync(new URL(path, import.meta.url), 'utf8'),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.ESNext
      }
    }
  ).outputText;
}

function moduleUrl(source) {
  return 'data:text/javascript;base64,' +
    Buffer.from(source).toString('base64');
}

const identityUrl = moduleUrl(
  compile('../src/auth/identity.ts')
);

const {
  parseCustodyRecord,
  requireRegistryAgreement
} = await import(moduleUrl(
  compile('../src/auth/hypersnapRegistry.ts')
    .replace(/(['"])\.\/identity\1/g,
      JSON.stringify(identityUrl))
));

const custody =
  '0x7f512e5395010964a57e1fcbe1dfe5a92e5cd91b';

const legacy = {
  type: 'EVENT_TYPE_ID_REGISTER',
  chainId: 10,
  fid: 2,
  idRegisterEventBody: {
    eventType: 'Register',
    to: custody
  }
};

const native = {
  fid: '4294967296',
  custodyAddress: custody
};

test('legacy registry response is normalized', () => {
  assert.deepEqual(
    parseCustodyRecord('legacy', legacy, custody),
    { kind: 'legacy', fid: '2', custody }
  );
});

test('native registry response preserves FID', () => {
  assert.deepEqual(
    parseCustodyRecord('native', native, custody),
    { kind: 'native', fid: '4294967296', custody }
  );
});

test('large string FIDs retain precision', () => {
  const fid = '9007199254740993';

  assert.equal(
    parseCustodyRecord('native', {
      ...native, fid
    }, custody).fid,
    fid
  );
});

test('unsafe numeric FIDs are rejected', () => {
  assert.throws(() =>
    parseCustodyRecord('native', {
      ...native, fid: Number.MAX_SAFE_INTEGER + 1
    }, custody)
  );
});

test('foreign custody is rejected', () => {
  assert.throws(() =>
    parseCustodyRecord(
      'native', native, '0x' + 'ab'.repeat(20)
    ),
    /custody mismatch/
  );
});

test('incorrect registry chain is rejected', () => {
  assert.throws(() =>
    parseCustodyRecord('legacy', {
      ...legacy, chainId: 1
    }, custody)
  );
});

test('unsupported registry event is rejected', () => {
  assert.throws(() =>
    parseCustodyRecord('legacy', {
      ...legacy,
      idRegisterEventBody: {
        ...legacy.idRegisterEventBody,
        eventType: 'Unknown'
      }
    }, custody)
  );
});

test('matching registry records agree', () => {
  const record =
    parseCustodyRecord('native', native, custody);

  assert.deepEqual(
    requireRegistryAgreement([record, { ...record }]),
    record
  );
});

test('single registry response is insufficient', () => {
  const record =
    parseCustodyRecord('native', native, custody);

  assert.throws(() =>
    requireRegistryAgreement([record]),
    /Insufficient/
  );
});

test('conflicting account ownership is rejected', () => {
  const record =
    parseCustodyRecord('native', native, custody);

  assert.throws(() =>
    requireRegistryAgreement([
      record, { ...record, fid: '4294967297' }
    ]),
    /Conflicting/
  );
});
