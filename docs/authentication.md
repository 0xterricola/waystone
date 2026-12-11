# Authentication and trust boundaries

Waystone supports optional, read-only authentication.
Guest access does not require authentication.

## Farcaster

Sign In with Farcaster uses an external authentication
relay and Optimism RPC access.

Waystone verifies the signed authentication message,
account authorization, audience, session-key binding,
challenge and expiration.

Verification depends on the correctness and availability
of the configured RPC infrastructure.

## Hypersnap

Waystone verifies an Ethereum wallet signature locally
and requires matching custody records from two configured
Hypersnap nodes.

Both nodes are queried for legacy and native accounts.
Missing agreement, conflicting ownership, ambiguous
registrations and unavailable nodes fail closed.

Wallet signature verification establishes control of
the signing address. Account ownership is node-attested.

Matching registry responses do not establish independent
consensus, authoritative current ownership or freshness.

Legacy registration events may represent historical
custody. Both nodes may return stale or incorrect data.

Consequently, Hypersnap authentication must not be used
as authoritative proof of current account ownership for
financial settlement, privileged operations or publishing
authorization.

## WalletConnect

WalletConnect requests personal_sign permission only.

Authentication attempts use isolated ephemeral storage.
Local storage is disposed after each attempt.

Remote wallet session termination depends on relay
availability. Local disposal does not guarantee remote
revocation.

## Session scope

Authentication does not authorize publishing, transactions,
delegated posting keys or public presence.

Sessions remain in application memory and expire within
24 hours. Signing out removes the local session.

Signing out does not independently revoke previously
issued authentication proofs.

## Infrastructure

Waystone requires no application-operated authentication
backend. External relays, RPC endpoints and registry nodes
remain infrastructure dependencies.

Backend-free does not mean trustless.

## Future authorization

Publishing, multiplayer identity and public presence
require separate authorization and security review.

Hypersnap ownership freshness must be established before
using registry attestations for privileged authorization.
