# Reaction authorization lifecycle

Status: implementation in progress.

## Boundaries

- Identity authentication grants no publishing authority.
- Initial publishing support targets Hypersnap only.
- A separate wallet approval registers a fresh Ed25519 key.
- The private key remains non-exportable and memory-only.
- Initial A10 protocol scopes were REACTION_ADD and REACTION_REMOVE.
- A10 exposed likes; A11 added recasts using the same scopes.
- Network TTL is a sliding 3600-second window.
- Local authorization has an absolute maximum lifetime of one hour.
- Existing account signers must never be modified.

## Registration

1. Require a current Hypersnap identity session.
2. Resolve custody through both configured registry nodes.
3. Require the resolved FID to match the identity session.
4. Generate a fresh posting key.
5. Obtain agreement on the current user nonce.
6. Request SignedKeyRequest and KeyAdd wallet signatures.
7. Recover and verify both custody signatures locally.
8. Recheck identity, custody, nonce and authorization deadline.
9. Encode KEY_ADD and sign its message digest.
10. Submit once to the configured Hypersnap submission node.
11. Confirm the exact signer on both configured registry nodes.
12. Activate publishing only after successful confirmation.

## Lifecycle states

- disabled: no publishing authorization
- authorizing: wallet approval or registration preparation
- registering: registration submitted, confirmation pending
- active: confirmed restricted signer, local deadline valid
- uncertain: registration or revocation outcome unresolved
- revoking: publishing disabled, remote removal pending
- closed: local key disposed

## Failure handling

Before submission, failed authorization disposes the pending key.

After submission, network failure or cancellation does not prove
registration failed. Keep publishing disabled and preserve the
key in memory for bounded reconciliation or self-revocation.

Never automatically register a replacement key while an earlier
registration outcome remains unresolved.

Node absence immediately after submission is not sufficient to
rule out delayed registration.

## Revocation

1. Disable publishing immediately.
2. Block new reaction operations.
3. Obtain the current requester nonce from both nodes.
4. Encode KEY_REMOVE for the exact locally generated key.
5. Sign with that same Ed25519 key.
6. Submit once.
7. Require explicit signer absence on both nodes.
8. Dispose the local key.

If remote removal cannot be confirmed, report the unresolved
state. Local disposal must never be described as remote revocation.

Browser termination can prevent remote cleanup. The protocol TTL
limits inactivity, not absolute registration lifetime.

## Trust model

Dual-node agreement is node-attested evidence, not a consensus
proof or independently verified current custody state.

No automatic cross-network submission, identity fallback,
transaction requests or recovery phrase import.

## Release gates

- Offline lifecycle and cancellation tests.
- Independent KEY_ADD and KEY_REMOVE wire verification.
- Reaction target and state confirmation.
- Controller-accessible authorization and revocation UI.
- Full authentication and reader regression.
- Production wallet compatibility validation.
- Explicitly approved live registration, reaction and revocation.

## A11: Recast publishing

Waystone supports likes, unlikes, recasts and undo recasts
through the same restricted reaction signer.

Recasts use reaction type 2 and the existing reaction
add/remove message scopes. No additional wallet permissions
or authorization lifetime changes are required.

Likes and recasts share the same operation lock, submission
transport, timestamp guard and uncertainty handling.

Additions require exact active-message confirmation across
both nodes. Removals establish observed reaction absence,
not independent proof of removal-message inclusion.

## A12: Publishing authorization expansion

New publishing signers request exactly these message scopes:

- CAST_ADD (1)
- REACTION_ADD (3)
- REACTION_REMOVE (4)

CAST_ADD permits both replies and original casts at the
protocol level. A12 restricts composition to parent-bound
replies in the application, not through a protocol-enforced
reply-only permission.

The typed-data authorization, serialized KEY_ADD and remote
signer confirmation must agree on the exact scope set.
Missing, duplicate or additional scopes are rejected.

CAST_REMOVE, LINK_ADD, LINK_REMOVE and profile modification
permissions remain excluded.

The one-hour local lifetime, remote TTL, memory-only key
storage, explicit approval and revocation remain unchanged.
Existing reaction-only signers are not automatically upgraded.


## A13: Cast publishing and removal authorization

New publishing signers request exactly these message scopes:

- CAST_ADD (1)
- CAST_REMOVE (2)
- REACTION_ADD (3)
- REACTION_REMOVE (4)

This supersedes the A12 scope set. CAST_REMOVE permits
deletion of existing and newly published casts belonging
to the authorized account.

A fresh wallet approval is required. Existing A12 signers
are not silently expanded or automatically replaced.

The application must independently verify cast ownership
against both configured nodes before signing a deletion.
Deletion requires explicit user confirmation.

Deletion confirmation requires the exact submitted removal
message and explicit target absence on both nodes.
Generic network errors do not establish absence.

LINK_ADD, LINK_REMOVE and profile modification remain excluded.

Memory-only key storage, the absolute one-hour local limit,
remote TTL, shared operation lock and revocation requirements
remain unchanged.


## A14: Follow and unfollow authorization

New publishing signers request exactly these message scopes:

- CAST_ADD (1)
- CAST_REMOVE (2)
- REACTION_ADD (3)
- REACTION_REMOVE (4)
- LINK_ADD (5)
- LINK_REMOVE (6)

This supersedes the A13 four-scope authorization.

The protocol grants link-add and link-remove message
authority. It does not restrict that authority specifically
to the follow relationship type. Waystone's application
encoder restricts link publishing to follow/unfollow.

LINK_COMPACT_STATE, profile modifications, verification
changes, storage lending and signer-management authority
remain excluded from delegated publishing scopes.

A fresh Ed25519 key and explicit wallet approval are
required. A13 signatures cannot authorize A14 scopes.
Existing signers are never modified or silently upgraded.

Typed-data approval, packed protobuf scopes and remote
signer confirmation must agree on the exact scope set.
Missing, duplicate and additional scopes are rejected.

The existing absolute one-hour local lifetime, sliding
3600-second remote TTL, memory-only custody and shared
publishing lock remain unchanged.

Self-revocation encoding and explicit dual-node signer
absence confirmation remain unchanged.

The active relationship endpoint exposes LINK_ADD records,
not LINK_REMOVE inclusion. Unfollow state reconciliation
must distinguish observed relationship absence from
confirmation of an exact removal message.

Upstream scope admissibility and enforcement were reviewed
at revision 5d5cd8213cb272a58908ac2967768ac9b30706b4.
Live follow/unfollow publishing acceptance remains pending.
