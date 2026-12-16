# Waystone

**A playable interface for the social web.**

[Play Waystone](https://0xterricola.github.io/waystone/)

## The story

What if exploring the social web felt like playing a video game?

Social media interfaces are largely built around scrolling,
engagement and endless streams of information. Waystone takes
a different approach: people are characters, communities are
worlds, curated feeds are cartridges, and conversations are
paths waiting to be explored.

Inspired by classic role-playing games, handheld consoles and
the open social web, Waystone transforms familiar social
interactions into an immersive experience driven by curiosity.

There are no scores, quests, leaderboards or rewards for
engagement. The experience is about discovering people,
following conversations and choosing your own path.

## The experience

- **The Atlas** — Choose a world to explore.
- **Cartridges** — Collect, import and share community-curated
  feeds using the open caster-list format.
- **Characters** — Discover people through their posts,
  profiles and personal worlds.
- **Conversations** — Explore branching discussions and
  retrace your journey.
- **Appearance** — Change the atmosphere through built-in
  and custom themes.
- **Audio** — Explore with eight original synthesized
  sound palettes and soundtracks.
- **Leonida** — An illustrated smartphone experience set
  against a tropical coastal sunset, featuring the original
  Midnight Drive and Midnight Drift soundtracks.

## Play your way

Waystone is designed around controllers, with keyboard
and mouse navigation for computer players.

| Action | Keyboard | PlayStation 5 |
| --- | --- | --- |
| Start | Enter | Cross / Options |
| Navigate menus | Arrow keys | D-pad / Left stick |
| Select / Interact | Enter | Cross |
| Return | Escape | Circle |
| Menu | M | Options |
| Inventory (Atlas) | I | Triangle |
| Latest post (Feed) | Home | Triangle |
| Scroll content (Reader) | Up / Down | Left stick vertical |
| Previous (Reader) | Left | L1 |
| Next (Reader) | Right | R1 |

Connect a controller through USB or Bluetooth, press a
button to activate it and keep the browser window focused.

The Menu includes a dedicated Controls reference, appearance
settings, audio settings and fullscreen mode.

The DualSense controller has been tested directly.
Other standard-mapped gamepads are supported through the
browser's Gamepad API but have not been individually validated.

## An open social world

Waystone supports public social exploration across
Farcaster and Hypersnap.

Guest exploration requires no account creation, wallet
connection, transaction signing or application-specific
social graph.

Optional account authentication and separately authorized
Hypersnap publishing are supported. Authentication alone
does not grant publishing authority.

Farcaster publishing remains disabled pending native
browser submission and security acceptance.

Cartridges, appearance settings and audio preferences are
stored locally in the browser.

### Starter collection

New players begin with three worlds:

| World | Description |
| --- | --- |
| Live World | Discover public social activity |
| [poidh top 100](https://tabbycats.party/f/QyLfjTkq) | 73 accounts curated by @kenny |
| [Who's Paying](https://tabbycats.party/f/fCN4Wusb) | 13 accounts curated by @coolhat |

The community cartridges include original 16-bit-inspired
pixel-art covers.

Players can import additional cartridges, export individual
cartridges and curate worlds of their own.

Existing libraries are preserved. Removed starter cartridges
do not automatically return.

## Image privacy

The Menu includes a Remote images setting:

- **Automatic:** remote images load normally.
- **Click-to-load:** profile pictures use local pixel
  portraits, and image attachments require explicit consent.

Loading a remote image exposes your IP address to its host.
This setting does not anonymize network activity or undo
requests that have already occurred.

## Architecture

Waystone is a client-side web application built with
TypeScript, React and Vite.

- Browser Gamepad API for controller input.
- Web Audio API for synthesized music and sound effects.
- SVG and pixel artwork for world presentation.
- Illustrated handheld presentation for Leonida.
- Native video playback and HLS support.
- Open caster-list interoperability.
- Browser-local persistence.
- GitHub Pages for static hosting.
- Automated testing and deployment through GitHub Actions.

No application-specific backend is required.
Public social data and external media are retrieved from
their respective providers.

## Security and privacy

Waystone does not operate an application-specific backend.
External social nodes, authentication relays, RPC endpoints
and media hosts remain infrastructure dependencies.

Authentication, publishing and multiplayer participation
are distinct authorization scopes.

Authentication and publishing signing keys remain in
application memory. Local disposal does not guarantee
remote revocation of previously granted permissions.

Browser-local storage includes preferences, cartridge
libraries, node configuration and bounded cast-origin
metadata.

See the technical documentation:

- [Authentication](docs/authentication.md)
- [Publishing security](docs/farcaster-publishing-security.md)
- [Reaction authorization](docs/reaction-authorization.md)
- [Network interoperability](docs/network-interoperability.md)
- [Tavern architecture](docs/tavern-presence.md)
- [Living Atlas architecture](docs/multiplayer-worlds.md)

## Development

Install dependencies:

```sh
npm ci
```

Start the development server:

```sh
npm run dev -- --host 127.0.0.1 --port 5174 --strictPort
```

Open http://127.0.0.1:5174/

Run the regression suite:

```sh
npm test
```

Create a production build:

```sh
npm run build
```

## Origins

Waystone began as an exploration of
[TabbyCats](https://github.com/justinquidli/tabbycats),
created by Justin Ahn, and its approach to the open social
web and portable curated feeds.

It builds upon that foundation while exploring a different
interaction model: social browsing as play.

Thank you to the developers, curators and communities
building the open social web.

See the repository's license and third-party notices for
upstream attribution and licensing information.

## Status

Waystone is an experimental social exploration client
under active development.

| Capability | Availability |
| --- | --- |
| Farcaster and Hypersnap exploration | Public |
| Cartridges and Personal Worlds | Public |
| Controller and keyboard navigation | Public |
| Optional account authentication | Public |
| Hypersnap publishing | Public, separately authorized |
| Farcaster publishing | Disabled |
| Tavern multiplayer | Development only |
| Encrypted Tavern conversations | Development only |
| Living Atlas multiplayer | Development only |

The production Tavern presents an availability notice.
Multiplayer authorization and transport initialization
are disabled in production builds.

Experimental multiplayer has been validated against a
local native Logos mesh. Public connectivity, maintained
transport interoperability, genuine account approval
acceptance and independent security review remain pending.

Community cartridge publisher proofs are preserved but
are not independently verified by Waystone.

---

**Find your people. Choose your path.**
