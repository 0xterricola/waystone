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

## Transport lifecycle

The transport is independent of React and authentication.
It accepts an injected backend and bounded binary payloads.

- Single-use transport instances.
- Explicit connection and disconnection.
- 30-second connection deadline.
- 15-second send deadline.
- Maximum payload of 16 KiB.
- One outgoing message in flight.
- No automatic retry of ambiguous submissions.
- Ignore incoming callbacks outside connected state.
- Dispose resources returned by a late connection.
- No storage or identity disclosure at this layer.

Accepted means the backend acknowledged submission,
not that any other player received the message.

The backend must honor cancellation and clean up
partially initialized resources if opening fails.
Cleanup completion depends on the backend settling.

The Waku-specific backend is implemented separately.

## Native Waku adapter

- Content topic: /waystone/1/tavern/json
- Cluster 1, automatic sharding across eight shards.
- Explicit lazy SDK initialization.
- Default Waku bootstrap, DNS and peer exchange.
- Persistent peer-cache discovery disabled.
- Require LightPush and Filter peer availability.
- Require successful Filter subscription.
- Ephemeral outgoing encoding.
- Reject foreign topics and non-ephemeral messages.
- SDK automatic submission retries disabled.
- No Store history retrieval.

LightPush acknowledgement does not establish recipient
delivery. Cancellation cannot retract submitted messages.

The SDK does not expose AbortSignal parameters for all
operations. Cleanup may depend on pending SDK operations
settling.

Connected represents successful initial setup, not
continuous network health.

Cluster and shard configuration require public-network
interoperability validation.

Adapter tests exercise synthetic SDK dependencies.
Browser bundling does not establish runtime connectivity.

## Connection loss

The Waku adapter propagates connection-loss events
to the independent transport lifecycle.

Loss of connectivity:

- Invalidates pending sends.
- Suppresses subsequent incoming messages.
- Moves the transport into failed state.
- Removes network event listeners.
- Unsubscribes and stops the Waku node.

A previously failed instance cannot reconnect.
A fresh transport instance is required.

The adapter also checks connectivity before sending
and before completing initialization.

Connection events do not establish continuous Filter
subscription availability or end-to-end delivery.

SDK operations already dispatched may still complete
after cancellation. Their outcome remains unknown.

No automatic rejoin or presence announcement.

## Presence statement protocol v1

Dedicated authorization audience:

https://0xterricola.github.io/waystone/?purpose=tavern

Presence uses a fresh non-exportable P-256 key,
not an existing login key or delegated posting key.

Canonical UTF-8 JSON array:

    [
      domain, version, audience, contentTopic,
      network, fid, publicKey, credentialDigest,
      joinId, sequence, issuedAt, expiresAt,
      kind, signature
    ]

The signature covers the canonical first thirteen fields.

- ECDSA P-256 with SHA-256.
- Raw 64-byte signature encoded as lowercase hex.
- Uncompressed public key encoded as lowercase hex.
- SHA-256 credential digest, lowercase hex.
- Random 256-bit join identifier.
- Join starts at sequence zero.
- Heartbeat and leave require positive sequence numbers.
- Maximum statement lifetime: 60 seconds.
- Future clock tolerance: five seconds.
- Maximum statement size: 2048 bytes.
- Reject noncanonical UTF-8 JSON encodings.

Verification establishes statement integrity and
possession of the corresponding private key.

It does NOT establish ownership of the claimed FID.
A separately verified Tavern credential must bind the
network, FID, public key, audience and credential digest.

Existing read-only login proofs must not be disclosed.
The credential wire format and verification mechanism
are subsequent work.

Replay protection requires receiver-side sequence state,
credential expiration and departed-session tracking.
Deduplication must not depend on ECDSA signature bytes,
which can be malleable.

Presence expiration does not guarantee immediate
remote disappearance after local departure.

No statement transmission is enabled at this checkpoint.

## Tavern credentials v1

Credentials are independent of login proofs and
delegated publishing authorization.

Canonical UTF-8 JSON array:

    [
      domain, version, audience, contentTopic,
      network, fid, publicKey, joinId,
      issuedAt, expiresAt, proof, signature
    ]

Domain: waystone:tavern:credential

- Maximum credential lifetime: 30 minutes.
- Maximum encoded credential size: 12 KiB.
- Fresh P-256 key per Tavern authorization.
- Join identifier derived from the key's random challenge.
- Hypersnap proof: normalized wallet address.
- Farcaster proof: dedicated signed SIWF message.
- SHA-256 digest of canonical credential bytes.
- Independent account ownership verification required.

Authenticated presence must match the verified network,
FID, public key, join identifier and credential digest.

Statements cannot predate or outlive their credential.
Expiration and cancellation are checked after asynchronous
verification. Credential bytes are snapshotted before
asynchronous processing.

Public credential disclosure requires explicit consent.
Verified credential records exclude raw proof material.

Native account verification and credential issuance
remain separate checkpoints.

Tests use real P-256 signatures and synthetic trusted
account-verifier fixtures, not live account verification.

No credential or presence broadcasting is enabled.

## Hypersnap Tavern authorization

Dedicated EIP-191 wallet message, separate from login
and social-feed publishing permissions.

The signed message binds:

- Tavern credential domain and version.
- Audience and content topic.
- Hypersnap network, FID and wallet address.
- Fresh P-256 public key and join identifier.
- Issuance and expiration timestamps.

The message explicitly discloses the public nature
of Tavern presence and conversations.

Verification first recovers the wallet address from
the signature, then independently resolves Hypersnap
custody ownership using the existing registry resolver.

Invalid signatures are rejected before registry lookup.

Registry failure, ownership mismatch, cancellation
and expiration fail closed.

Regression tests use real wallet and presence signatures
with synthetic registry responses. Live registry
interoperability remains an acceptance requirement.

Wallet approval and credential transmission are not
enabled by this milestone.

## Farcaster Tavern authorization

Use a dedicated SIWF authorization, verified through
the existing Farcaster SDK and Optimism RPC infrastructure.

The Tavern nonce is SHA-256 of the canonical UTF-8
JSON array:

    [
      credentialDomain, credentialVersion,
      "farcaster", audience, contentTopic,
      publicKey, joinId
    ]

This nonce domain is distinct from read-only login.

Require the verified FID, audience, issuance timestamp
and expiration timestamp to exactly match the credential.

The SDK verifies the signed message and key-bound nonce.
Preserve the existing Farcaster auth-address policy.

No login proof, posting signer or publishing permission
is used as a Tavern credential.

Credential verification fails closed on signature failure,
identity mismatch, invalid timestamps, expiration or
cancellation.

The tests exercise the SDK verification boundary with
synthetic responses and real P-256 presence signatures.
They do not establish live SIWF interoperability.

Dedicated QR issuance, explicit public-proof disclosure
consent and account freshness checks remain outstanding.

No Farcaster authorization request or public message
is submitted by this checkpoint.

## Hypersnap credential issuance

Authorization requires explicit public-disclosure consent
and an explicitly selected, unexpired Hypersnap session.

The issuer resolves wallet custody before requesting
approval, creates a fresh non-exportable P-256 key,
and requests only a dedicated personal_sign authorization.

The returned wallet signature and custody ownership
are independently verified before accepting the
credential. The connected wallet is checked again.

Credential expiration is bounded by both the Tavern
credential lifetime and selected session expiration.

Cancellation, rejection, ownership changes, account
changes and stale selection prevent successful issuance.

The caller supplies a live authorization-context guard.
UI integration must invalidate this guard on session
replacement, identity changes, departure or dismissal.

Authorization material remains in memory. Credential
bytes are returned as defensive copies.

No Waku connection, transaction submission, social
publishing, persistence or automatic broadcast occurs.

Wallet operations may remain pending after cancellation;
late results cannot complete a cancelled authorization.

The caller owns the returned authorization lifetime.
A dedicated disposal and signing lifecycle follows.

Tests use synthetic wallets and registry responses
with real EIP-191 and P-256 signatures.

## Farcaster credential issuance

A dedicated SIWF channel requires explicit public
disclosure consent and a selected Farcaster identity.

Generate a fresh non-exportable P-256 session key
and a Tavern-specific key-bound nonce.

- Trusted Farcaster QR destination validation.
- Five-minute authorization deadline.
- Credential expiration bounded by selected session.
- Signed timestamps parsed and independently verified.
- Exact verified FID must match selected identity.
- One status request in flight.
- Single successful completion per attempt.
- Cancellation and dismissal invalidate late results.

The signed issuance timestamp may be rounded down to
the second in which the channel was requested.

Parsing SIWE fields is not authentication. The native
SDK independently verifies the signed authorization.

The UI must present public-proof disclosure before
requesting QR approval. Normal login consent is
insufficient for Tavern authorization.

No existing login proof is transmitted or reused.

Authorization does not initiate Waku connectivity,
submit transactions, publish social messages or
broadcast presence.

The regression fixtures exercise synthetic SDK
responses. Live SIWF interoperability remains unverified.

## Shared authorization lifecycle

Both credential issuers return the same authorization
interface. The presence engine receives no private key.

Authorization exposes:

- Verified credential metadata.
- Defensive copies of public credential bytes.
- Signed presence statement generation.
- Active-state inspection.
- Idempotent disposal.

The authorization owns sequence allocation.
Join starts at zero, followed by heartbeats or leave.

Only one signature operation may be active at a time.
Every generated statement is independently checked
against the verified credential before being returned.

Statement expiration cannot exceed credential expiration.

Signing a leave statement disposes the authorization.
Callers must snapshot any required credential bytes
before requesting the terminal leave signature.

Cancellation and expiration invalidate pending
signatures and release the owned key reference.

Disposal overwrites the owned credential byte buffer.
JavaScript cannot guarantee cryptographic memory
zeroization or immediate garbage collection.

The QR attempt deadline is separate from the lifetime
of a successfully issued credential.

The external authorization-context guard must be
invalidated by the future UI on identity replacement,
session expiration or explicit departure.

Browser timeout delivery may be delayed while suspended.
Wall-clock expiration is independently enforced before
and after signing.

No Waku connectivity or presence transmission occurs.

## Presence wire envelope v1

Canonical UTF-8 JSON array:

    [
      "waystone:tavern:frame",
      1,
      credentialArray,
      signedPresenceArray
    ]

Credential and statement arrays are embedded directly,
without escaped JSON strings or Base64 encoding.

Maximum credential size: 12 KiB.
Maximum statement size: 2 KiB.
Maximum transport payload: 16 KiB.

Join, heartbeat and departure carry their credential.
Late-arriving participants can authenticate heartbeats
without retrieving historical messages.

Receivers validate canonical encoding, payload bounds,
presence signatures and credential binding before
performing network account-ownership verification.

WebCrypto receives an explicitly owned byte buffer
when calculating the credential digest.

The authenticated boundary independently verifies
the credential and rechecks signature validity,
expiration and cancellation.

Authentication alone does not prevent replay.

Bounded verification concurrency, freshness-aware
credential caching, sequence tracking and departure
tombstones remain subsequent work.

No public network connectivity or broadcasts are enabled.

## Verified player registry

The registry consumes authenticated presence frames
from the trusted receiver verification pipeline.

Network-qualified FIDs identify players.
Join identifiers distinguish individual visits.

Multiple active visits for one identity appear as one
player with an active session count.

A valid heartbeat can introduce a previously unknown
player without historical join retrieval.

Each visit maintains a sequence high-water mark.

Duplicate, reordered and timestamp-regressing statements
cannot advance existing presence state.

A valid departure creates a terminal tombstone for
that visit, even when received before its join.

A departed visit cannot return. Fresh authorization
with a new join identifier is required.

Presence expiration removes a visit from the visible
roster without deleting its replay-protection state.
A newer valid heartbeat may restore a timed-out visit.

Replay state and departure tombstones remain until
credential expiration.

Capacity is bounded to 512 tracked sessions, including
inactive records and tombstones.

At capacity, new visits are rejected rather than
evicting unexpired replay-protection state.

Receiver time never moves backward within a registry
instance, preventing clock rollback from reviving
already expired credentials.

Roster snapshots contain immutable minimal identity
metadata, not credential proofs or wallet signatures.

Closing the registry clears all local participant state.
Replay protection is limited to the registry lifetime;
no persistent tracking or global replay protection.

This registry does not authenticate raw network data.
Bounded verification concurrency, credential freshness
and cache management belong to the receiver pipeline.

No public network connectivity or broadcasts occur.

## Receiver pipeline

Authenticate wire frames before applying registry state.
Dispatch ownership verification by explicit network.

Default limits:

- Four concurrent frame verifications; no queue.
- 512 cached credential digests.
- 60-second positive ownership cache.
- 24 new ownership lookups per ten-second window.
- Ten-second cooperative verification deadline.

Cache only successful exact ownership bindings.
Credential expiration bounds cache freshness.
Cache eviction never removes registry replay state.

Outstanding SDK operations occupy their concurrency slot
until they settle, even if cancellation is ignored.
Closing invalidates late results and clears local state.

Previously accepted presence remains subject to its
signed expiration. Ownership freshness is checked when
accepting frames, not continuously between frames.

These are local resource bounds, not network-wide
spam or Sybil resistance guarantees.

No public connectivity or broadcasting enabled.

## Multiplayer presence engine

Explicitly starting an authorized visit connects the
transport and transmits a signed join frame.

Heartbeats are scheduled every 20 seconds, with a
one-second pulse for expiration and connection checks.

Outbound signing and transmission are serialized.
Unknown delivery is distinct from accepted delivery.

The roster contains remote network-qualified identities.
The locally selected identity is excluded from its own
remote roster.

Visible remote presence expires at the earlier of
signed statement expiration and ownership freshness.
Replay state survives visibility expiration.

Graceful departure signs a terminal leave frame and
releases authorization and transport resources.

If departure overlaps an outstanding transmission,
close immediately without attempting another send.
Remote presence then expires independently.

Cancellation, stale context, authorization expiration
and connection loss terminate the visit.

No automatic reconnection or reauthorization.
Already dispatched network messages cannot be recalled.

The engine accepts an injected transport backend.
Regression uses simulated transport and ownership
responses with real P-256 cryptography.

No production UI or live Waku connectivity is enabled
by this milestone.

## Atlas integration

The Tavern is a permanent Atlas destination after
Cartridge Exchange. Existing cartridge indices remain
unchanged.

Entering the lobby does not start Waku or announce
presence. Identity selection and explicit authorization
are required.

The lobby supports mouse, keyboard and controller
navigation. Unfocused controller confirmation cannot
implicitly authorize public presence.

Hypersnap supports browser wallets and the existing
restricted WalletConnect pairing infrastructure.

WalletConnect account inspection reads the approved
local namespace without requesting additional remote
wallet permissions.

Approval cancellation is separate from the successfully
issued Tavern authorization lifetime.

Returning through the Tavern controls attempts graceful
departure. Opening the pause menu closes the visit
immediately; remote presence expires independently.

Live wallet approval, Waku interoperability and physical
controller acceptance remain outstanding.

## Release hardening

Verified credential and authenticated frame provenance
requires exact object membership in module-private
WeakSets. Copying a verified object does not transfer
its verification status.

Ownership verifier injection remains a trusted internal
dependency, not an interface for untrusted network code.

Initialization cleanup errors propagate to the transport
owner. An uncertain partial SDK startup or shutdown
prevents the UI from releasing its transport ownership
gate. No subsequent Tavern connection may start until
the application is reloaded.

The SDK connection event indicates general connectivity,
not continuous Filter subscription availability.

LightPush automatic retry is disabled. A successful peer
acknowledgement does not establish recipient delivery.

Live public-network interoperability remains subject
to production acceptance.

## Experimental native Logos Delivery transport

Development-only integration, validated December 15, 2026.

The experimental backend uses an explicitly configured loopback
WSS endpoint, cluster 42, eight shards and Yamux 7.0.4.
Public bootstrap and discovery are disabled.

Enable the experiment locally with the following shell command:

    export VITE_TAVERN_LOGOS_ENDPOINT="$(cat "$HOME/Developer/logos-browser-interop/lab/runtime/peer-multiaddr.txt")"
    npm run dev -- --host 127.0.0.1

The endpoint must use WSS port 18000 and include the expected
native peer identity.

The self-signed lab certificate requires a scoped browser
trust exception. Never disable certificate validation globally.

Validation includes signed presence joins, heartbeats,
mutual player discovery and departure through native Logos
Delivery using two independent browser contexts.

Account ownership verification in the acceptance fixture is
synthetic. Session signatures and network transport are real.

Production builds exclude the experimental backend and Yamux.
Public activation remains blocked by WSS infrastructure
availability and maintained Yamux compatibility.

Shutdown timeout indicates uncertain cleanup rather than
successful resource disposal. Never reuse an uncertain
transport session or retry ambiguous submissions automatically.
