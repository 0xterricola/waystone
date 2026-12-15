# Waystone Tavern

## Architecture

Static browser client using Waku SDK 0.0.36.
Native peer discovery, LightPush and Filter.
No Waystone-operated backend.

Presence and chat are initially public and ephemeral.
Ephemeral encoding does not guarantee confidentiality
or deletion by recipients.

SDK initialization must follow explicit Tavern entry.
Authentication must never automatically disclose presence.
Publishing keys must never be reused for presence.

## Dependency security

Node 22 is required.

Scoped dependency overrides:

- @waku/enr: @libp2p/crypto 5.1.22
- @waku/core: uuid 11.1.1

Waku pins libp2p 2.8.11, which depends on peer-store 11.x.
Do not force peer-store 12.x into this dependency tree.

Peer-store 11.2.7 receives a local security backport
of the identity consistency check from upstream commit:

https://github.com/libp2p/js-libp2p/commit/3bf5d395cbca1488eea6e87cd771e4613b661c30

Advisory:

https://github.com/advisories/GHSA-vrf4-mx87-p53w

The patch checks the exact original source and distribution
file hashes and rejects unexpected upstream modifications.

Installation and npm build/test/dev lifecycle hooks
apply and validate the patch.

Regression tests exercise the real peer-store using
synthetic keys and an in-memory datastore without networking.

npm audit may continue reporting the advisory because
the installed package retains its upstream version number.
This is a local mitigation, not an upstream patched release.

Remove the backport when a compatible patched upstream
dependency becomes available.

## Remaining release gates

- Independent dependency and backport review.
- Browser runtime and public Waku peer connectivity.
- Signed presence and identity disclosure authorization.
- Replay resistance and bounded resource consumption.
- Controller integration.
- Independent multi-client communication.

No live presence is enabled by this dependency milestone.
