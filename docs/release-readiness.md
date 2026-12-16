# Release readiness

Date: 2026-12-15

## Validated baseline

A17 experimental multiplayer milestone: 0f9fc65.

- Full application regression: 1,494 passing.
- Focused multiplayer regression: 472 passing.
- Development Tavern browser regression: six passing.
- Production Tavern browser acceptance: one passing.
- Responsive lobby navigation: 320px through 1440px.
- Production build: 627 emitted module entries audited.
- Experimental multiplayer protocol markers excluded.
- No application-specific backend introduced.

Final release regression is required before deployment.

## Production boundaries

Guest exploration, authentication and separately
authorized Hypersnap publishing remain available.

Farcaster publishing remains disabled.

Tavern multiplayer authorization is disabled in
production. Native Logos, Waku multiplayer runtime,
private conversation activation and Living Atlas
remain experimental.

Production browser acceptance verifies guest navigation,
disabled identity controls, absence of approval controls,
zero wallet requests, zero WebSocket connections and
no unexpected external HTTP requests.

Six known social node GET /v1/info endpoints are
classified as ordinary health checks. All external
HTTP requests are intercepted during this test.

This acceptance does not establish authenticated
production browser behavior or public connectivity.

## Dependency security

npm audit reported five high-severity dependency
entries tracing to one root advisory:

GHSA-vrf4-mx87-p53w

The installed peer-store source and distribution
backport passed integrity verification.

Three real peer-store security regression tests passed.

The advisory remains visible because the installed
package retains its upstream version identifier.
Independent review remains outstanding.

Do not force the proposed Waku downgrade or
incompatible peer-store major-version upgrade.

## Outstanding multiplayer release gates

- Independent security and dependency review.
- Genuine Farcaster and Hypersnap account approval.
- Public browser-compatible network infrastructure.
- Maintained native transport interoperability.
- Independent public multi-client acceptance.
- Physical controller and visual multiplayer acceptance.

Local native Logos mesh validation does not establish
public network availability.

## Known limitations

- Production build reports a nonblocking chunk-size warning.
- Physical controller acceptance is not replaced by
  simulated browser gamepad testing.
- Responsive lobby tests do not validate every active
  conversation layout.
- No claim of complete security or network anonymity.
- No claim of cryptographic cross-network publishing isolation.
