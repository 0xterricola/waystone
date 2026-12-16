# Waystone Multiplayer Worlds

Status: A17 experimental implementation validated.
Baseline: A16.10, commit 3858314.

## Objective

Enable independently authenticated travelers to discover
one another across shared Waystone destinations using
decentralized messaging without an application backend.

## World model

Waystone currently navigates between discrete destinations.

The Atlas is a destination gateway.
Cartridges provide social exploration worlds.
Personal Worlds expose network-scoped traveler content.
The Tavern provides authenticated social interaction.

Multiplayer v1 synchronizes destination occupancy rather
than Cartesian coordinates or simulated physics.

Carousel selection is not movement.
Reading a post is not movement.
Only an explicitly entered, multiplayer-enabled
destination may become an advertised location.

## Authority

Each authenticated session owns its advertised location.

Remote statements establish authorship, not proof that
a participant actually rendered or visited a destination.

There is no authoritative game server, consensus over
movement, shared inventory or economic game state.

## Authorization

World participation requires explicit consent.

Reuse existing nonextractable ephemeral P-256 session
signing and account ownership verification machinery.

Do not reuse Tavern-scoped credentials as permission
to broadcast global world occupancy.

World authorization must have its own signed purpose,
audience, content topic and expiration boundary.

No transaction, social publishing or token permissions
are granted by world participation.

## Location identity

Destination identifiers must be stable across clients.

Never derive network-visible identity from carousel
indices, display names, local filenames or UI labels.

Personal Worlds must distinguish network and FID.

Cartridge identifiers require inspection of the existing
cartridge identity and installation contracts.

Local or custom destinations are not automatically
eligible for network disclosure.

## State synchronization

Use signed expiring location snapshots.

Each statement binds its protocol version, audience,
content topic, account identity, ephemeral session key,
credential digest, session ID, monotonic sequence,
destination identifier and validity interval.

Snapshots replace previous accepted state for the
same authenticated session.

Do not require a receiver to observe every transition.

Periodic refresh permits late discovery and recovery
from dropped snapshots.

No automatic retry of ambiguous submissions.

## Initial operating limits

Proposed defaults:

- Snapshot lifetime: 60 seconds.
- Refresh interval: 20 seconds.
- Maximum clock skew: 5 seconds.
- Maximum tracked sessions: 512.
- Minimum location publication interval: 1 second.
- Maximum transport payload: 16 KiB.

These are protocol resource limits, not gameplay rules.

Latest unsent destination state may be coalesced.
A session must never reuse a reserved sequence.

## Receiver admission

Apply bounded concurrency, canonical decoding, signature
verification, credential binding and ownership freshness.

Reject expired snapshots, invalid destinations,
replayed sequences and foreign authorization scopes.

Retain replay state and departure tombstones until
credential expiry. Never evict unexpired replay state
to admit a new participant.

Distinguish concurrent sessions belonging to the same
network-scoped account.

## Privacy

Multiplayer is opt-in and disabled by default.

Never broadcast carousel browsing, viewed casts,
search terms, drafts, wallet balances, private messages,
local files or precise real-world location.

Advertised world occupancy is public metadata.

Network observers can correlate identities, timing,
destinations and session transitions.

Leaving cannot erase observations retained by others.

Remote occupancy is ephemeral and held in memory.

## Lifecycle

Start only after dedicated world authorization.

Identity changes, expiration, explicit exit, transport
failure and cancellation invalidate local participation.

Signed departure is best effort.
Remote expiry remains authoritative when delivery fails.

No silent fallback to another backend or transport.

## Tavern compatibility

Preserve existing Tavern protocol and authorization
semantics, including experimental private conversations.

Do not automatically extend Tavern credentials or
share private conversation history across world sessions.

Coordinate connection ownership to prevent accidental
overlapping transport lifetimes.

## Production boundary

World multiplayer and native Logos transport remain
experimental until their respective release gates pass.

Existing production social navigation remains available
without multiplayer participation.

## Implementation checkpoints

A17.2: Authenticated location statements and registry.
A17.3: World authorization and synchronization engine.
A17.4: Explicit participation and remote occupancy UI.
A17.5: Native multi-browser acceptance and regression.

## Acceptance

Independent clients discover the same eligible world
occupancy through native Logos transport.

Explicit transitions update remote occupancy.

Unrelated locations remain isolated in the rendered
occupancy view.

Stale, replayed and unauthorized statements cannot
restore expired or departed sessions.

No browsing activity is published implicitly.

No centralized application backend.

## A17 implementation and acceptance

Implemented:

- Dedicated World authorization for Farcaster and Hypersnap.
- Nonextractable ephemeral session signing keys.
- Canonical signed location snapshots and credential binding.
- Bounded ownership verification and replay protection.
- Independent occupancy registries with expiring statements.
- Native Logos transport and isolated World content topic.
- Exclusive browser-runtime transport ownership across
  Tavern and World.
- Explicit Living Atlas participation and public disclosure consent.
- Remote traveler rendering and destination-scoped occupancy.
- Account invalidation, cancellation and departure handling.
- Production module-graph and bundle-marker isolation audits.

Validated:

- Native multi-browser World synchronization.
- Native Tavern presence and public conversations.
- Native encrypted private Tavern conversations.
- Rendered guest participation restrictions.
- Rendered consent and pending approval cancellation.
- Rendered multiplayer joining with real wallet signatures
  and synthetic custody resolution.
- Remote roster discovery, destination isolation and convergence.
- Explicit departure and Tavern navigation.
- Browser network interruption, local participation invalidation,
  remote occupancy expiration and no automatic reauthorization.
- Simulated cleanup failure retaining transport ownership.

Current limitations:

- World participation remains development-only.
- Native acceptance uses a local Logos test mesh.
- Account ownership is synthetic in automated native acceptance.
- Genuine Farcaster and Hypersnap approval acceptance remains pending.
- Public browser-compatible Logos infrastructure remains pending.
- Maintained native transport interoperability remains a release gate.
- Transport ownership is scoped to a browser runtime, not all tabs.
- Browser interruption acceptance does not establish a strict
  connection-loss detection latency guarantee.
- Multiplayer advertises destination occupancy, not proof of
  actual rendering or physical presence.
- Live World and custom cartridges are not multiplayer-enabled.
- Utility screens retain the previous advertised destination.
- Controller-specific multiplayer panel navigation and visual
  manual acceptance remain pending.

No application backend, centralized occupancy database,
transaction permissions or social publishing authority
is introduced by this implementation.
