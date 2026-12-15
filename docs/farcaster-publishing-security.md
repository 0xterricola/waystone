# Farcaster Publishing Security Boundary

## Reference implementations

- Snapchain: ae1e837c9c62bb8dabcfdbb166ce5fa4b01ae22e
- Hypersnap: 5d5cd8213cb272a58908ac2967768ac9b30706b4

## Verified protocol contracts

Both reference implementations use:

- EIP-712 domain name: Farcaster KeyAdd
- Domain version: 1
- Chain ID: 1
- Identical SignedKeyRequest and KeyAdd typed fields
- MAINNET discriminator: 1
- KEY_ADD message type: 16
- KEY_REMOVE message type: 17

Neither the custody authorization nor the mainnet discriminator
uniquely identifies Snapchain versus Hypersnap.

## Threat model

Network selection in Waystone is an application-level boundary,
not a cryptographically authenticated protocol identifier.

A signed envelope observed on one network could potentially be
accepted on the other if its account, custody, signer, nonce,
timestamp and other validation requirements are satisfied.

The actual cross-network acceptance behavior has not been tested
through live replay.

Separate posting keys limit accidental reuse and key compromise
blast radius, but cannot prevent copying a valid signed envelope.

Observing a signed envelope does not itself disclose its private
key or authorize arbitrary new messages.

Cross-network registration, social mutations and revocation must
be considered possible where the corresponding protocol state
and validation conditions permit them.

Sliding protocol TTL is not equivalent to an absolute local
authorization deadline.

## Mandatory application controls

- Generate independent nonextractable posting keys.
- Bind authorization to an exact authenticated network session.
- Independently verify current custody ownership.
- Require explicit approval for each network authorization.
- Request exactly the six existing publishing scopes.
- Preserve the absolute one-hour local authorization limit.
- Never reuse a signer or approval between network lifecycles.
- Never automatically fall back to another publishing network.
- Use network-specific nonce discovery and reconciliation.
- Never automatically resend an ambiguous submission.
- Block further publishing after uncertain remote outcomes.
- Preserve independent recovery and revocation state.
- Do not imply that local disposal revokes remote authority.

## Submission transport requirements

Waystone is a static, backendless browser client.

- Submit locally signed envelopes directly to native nodes.
- Do not introduce application-operated submission relays.
- Do not depend on proprietary publishing APIs.
- Never export signing keys or wallet credentials.
- Preserve bounded requests and explicit network selection.
- Never automatically retry ambiguous submissions.
- Require independent native node confirmation.

## Native browser compatibility blocker

At Snapchain reference ae1e837, the HTTP server provides
Access-Control-Allow-Origin but does not handle OPTIONS
preflight requests for protobuf submission.

All three tested public Farcaster nodes returned HTTP 404
for submission preflight requests.

Hypersnap supports the corresponding preflight requests.

The preferred resolution is upstream Snapchain CORS support
or an operator-provided native browser-compatible endpoint.

Farcaster publishing must remain disabled until direct
browser submission is verified.

CORS is not authentication and does not replace existing
RPC authorization or protocol validation.

## Release gate

Before enabling live Farcaster publishing:

1. Validate native registration and exact signer confirmation.
2. Validate independent recovery and revocation.
3. Verify transport and browser behavior.
4. Confirm that Hypersnap behavior remains unchanged.
5. Explicitly disclose the shared-domain replay limitation.
6. Obtain maintainer acceptance of the residual protocol risk.

Do not advertise cryptographic cross-network isolation.

Do not perform live cross-network replay experiments against
real user accounts as part of automated regression.


## Offline integration evidence

At Waystone commit a8bffcc:

- Full regression: 976 passed, zero failures.
- Native state API: nine public read compatibility cases passed.
- Real EIP-712 and Ed25519 signing exercised offline.
- Registration and self-revocation exercised against simulated nodes.
- All nine publishing operations exercised through the real factory.
- Ambiguous outcomes reconciled without automatic resubmission.
- Node disagreement blocks publishing and preserves recovery.
- Concurrent Farcaster and Hypersnap authorizations remain independent,
  including when the same FID and custody account are used.
- Session replacement during approval prevents submission.

These results establish application-level behavior, not live network
admission or cryptographic cross-network replay protection.

## Upstream browser transport contribution

Snapchain PR #1151:

https://github.com/farcasterxyz/snapchain/pull/1151

The proposed change implements protobuf CORS preflight support.
Local upstream HTTP regression passed 35 tests.

Upstream acceptance, deployment and browser verification remain
external release dependencies.

## Controller integration boundary

Controller-facing development may proceed offline.

- Publishing network selection must be explicit.
- Read-network selection must not implicitly change publishing authority.
- Switching identity or network must invalidate pending approval.
- Independent recovery and revocation must remain accessible.
- Farcaster live publishing remains disabled until release gates pass.
- No application-operated relay or backend is permitted.
