# Farcaster and Hypersnap interoperability

Research date: 2026-12-11
Baseline: d06989b
Method: read-only public node queries.

## Nodes

- https://snap.farcaster.xyz:3381
- https://crackle.farcaster.xyz:3381
- https://haatz.quilibrium.com
- https://hypersnap.imgnai.com

## Cast availability

Fourteen unique casts were sampled.

- Legacy FID 21024: five casts present on all four nodes.
- Native FID 4294967296: four casts present on both
  Hypersnap nodes; both Farcaster nodes returned HTTP 400.
- Native FID 4294967354: five casts with the same
  network availability pattern.

This sample does not establish a network-wide
replication rate.

## Native Hypersnap interactions

Nine interactions from two native Hypersnap accounts
were sampled against legacy cast targets.

All nine targets were present on both networks:

- Four replies.
- Three likes.
- Two recasts.

This establishes historical evidence that native
Hypersnap identities can interact with shared casts.

## Interaction visibility

Two native replies, one like and one recast were
checked against all four nodes.

Both replies were present on both Hypersnap nodes.
Both Farcaster nodes returned HTTP 400.

The like and recast targeted:

0x7db79c4fb38eedc26dcebcb7921f0903e661b0f7

Both Farcaster nodes returned 23 reactions.
Both Hypersnap nodes returned 25 reactions.

The sampled native like and recast were present on
both Hypersnap nodes and absent from the returned
Farcaster reaction lists.

Neither reaction result was reported as truncated.

## Identity Priority

Users may connect either or both network identities.

The primary identity expresses the user's preference.
The secondary identity extends interaction coverage.

Future routing must distinguish:

- Cast origin.
- Observed cast availability.
- Submission network.
- Acting identity.
- Current publishing authorization.
- Expected interaction visibility.

Prefer the primary identity when compatibility and
authorization are established.

Use the secondary identity only when the primary is
known to be incompatible and the secondary is eligible.

If the compatible identity is not connected, explain
the limitation and offer the relevant connection.

Unknown compatibility must not trigger automatic
fallback. Failed submissions must not be retried
under another identity automatically.

Always disclose the acting identity and submission
network before publishing.

## Limitations

Read availability does not establish write eligibility.

HTTP errors do not prove permanent network absence.

Historical interactions do not establish current
publishing authorization.

Cross-network replication is not guaranteed.

Identity authentication does not grant posting keys
or publishing permissions.

No signed messages were submitted during this research.
