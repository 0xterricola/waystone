import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(
  new URL('../node_modules/@libp2p/peer-store/', import.meta.url)
);

const pkg = JSON.parse(
  readFileSync(join(root, 'package.json'), 'utf8')
);

assert.equal(pkg.version, '11.2.7');

const files = [
  {
    path: 'src/index.ts',
    sha256: '83beaaf8aa1ce0f985c30348626140af1598e8b2c88f9825f7ecac69648ba9fb',
    anchor: '    const peerRecord = PeerRecord.createFromProtobuf(envelope.payload)\n',
    patch: `
    // GHSA-vrf4-mx87-p53w: bind record to envelope signer.
    if (!peerRecord.peerId.equals(peerId)) {
      return false
    }

`
  },
  {
    path: 'dist/src/index.js',
    sha256: '1bb2ff97bff5baaaa7c71f30f0813cbca8d385255a147444d82cc2958aad82a2',
    anchor: '        const peerRecord = PeerRecord.createFromProtobuf(envelope.payload);\n',
    patch: `
        // GHSA-vrf4-mx87-p53w: bind record to envelope signer.
        if (!peerRecord.peerId.equals(peerId)) {
            return false;
        }

`
  }
];

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

// Validate every file before modifying any.
const changes = files.map(file => {
  const path = join(root, file.path);
  const source = readFileSync(path, 'utf8');
  const patchedAnchor = file.anchor + file.patch;

  const original = source.replace(
    patchedAnchor, file.anchor
  );

  assert.equal(
    sha256(original),
    file.sha256,
    `Unexpected upstream contents: ${file.path}`
  );

  assert.equal(
    original.split(file.anchor).length,
    2,
    `Unexpected patch anchor: ${file.path}`
  );

  return {
    path,
    source,
    patched: original.replace(
      file.anchor, patchedAnchor
    )
  };
});

for (const file of changes) {
  if (file.source !== file.patched) {
    writeFileSync(file.path, file.patched);
  }

  assert.equal(
    readFileSync(file.path, 'utf8'),
    file.patched
  );

  console.log('PASS: verified backport', file.path);
}
