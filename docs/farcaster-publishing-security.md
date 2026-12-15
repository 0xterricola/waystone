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

Prefer a directly browser-compatible native endpoint.

If a relay is required, it must:

- Accept bounded, locally signed protobuf envelopes.
- Forward only to a fixed Farcaster submission destination.
- Never accept caller-controlled upstream URLs.
- Never hold private signing keys or wallet credentials.
- Never modify or automatically retry signed envelopes.
- Reject unsupported methods and content types.
- Apply bounded request sizes, timeouts and abuse controls.
- Avoid storing envelopes, signatures or user-linked diagnostics.
- Return no stronger guarantee than upstream admission.

CORS origin restrictions are not client authentication.

A relay can observe signed messages and client network metadata.
A stateless design does not guarantee anonymity or prevent
protocol-level replay.

Independent native node confirmation remains mandatory.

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
