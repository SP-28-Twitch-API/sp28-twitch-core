# StreamPulse (SP-28)

A Twitch creator dashboard and OBS overlay. Streamers log in with Twitch and get:

- **Dashboard**: followers, subscribers, Bits, live status and viewers, a live activity feed, and live chat with a messages-per-minute graph.
- **OBS overlay**: one browser-source URL that plays follow, sub, resub, gift, cheer and channel-point alerts the moment they happen on Twitch, plus an optional chat widget.
- **Alert settings**: turn each alert type on or off and change its text, duration and sound, with a preview and a "send test to overlay" button. Settings are saved to the account, so they follow the streamer to any browser and to OBS.
- **Five stream styles**: Pulse, Arcade, Cozy, Terminal and Studio. Changing the style updates the dashboard and the overlay at the same time.
- **Account control**: log out, regenerate the overlay URL, disconnect Twitch, or delete all data.
- **Demo mode**: the whole app works with made-up data and no Twitch account.

KSU CS 4850 Senior Project, Fall 2026. Team: Emir Bosnjak (team lead / developer), Kavi Sharma (developer), Jonah Gardin (QA).

---

## How it works

```
Twitch ── OAuth login ──────────────► Express backend (src/) ◄── Helix API (stats)
Twitch ── EventSub WebSocket ───────►   │  encrypted store (data/store.enc)
                                        │
            ┌───────────────────────────┼──────────────────────────────┐
            ▼                           ▼                              ▼
   React dashboard (frontend/)   /api/events/stream (SSE)      /ws/overlay (WebSocket)
   stats, settings, alerts       live feed + chat + status     OBS browser source
```

- **Login**: Twitch OAuth (authorization code flow with a `state` check). Tokens are stored per streamer with AES-256-GCM in `data/store.enc` and refreshed 5 minutes before they expire.
- **Stats**: Helix API calls, cached 30 seconds to 5 minutes, with a rate-limit budget per streamer.
- **Live events**: one EventSub WebSocket per streamer. It reconnects by itself, follows Twitch's reconnect instructions, and ignores duplicates and stale messages.
- **Dashboard updates**: server-sent events over the normal logged-in session.
- **Overlay updates**: a WebSocket authenticated by the secret overlay token in the URL.

## Requirements

- Node.js 20 or newer (CI uses 22)
- A Twitch application from <https://dev.twitch.tv/console> with the redirect URL `http://localhost:3000/auth/callback`
- OBS Studio, if you want to use the overlay on a stream

## Setup

```bash
git clone https://github.com/SP-28-Twitch-API/sp28-twitch-core.git
cd sp28-twitch-core
npm run setup              # installs backend and frontend packages
cp .env.example .env       # then fill it in, see below
```

Fill in `.env`:

| Value | Where it comes from |
|---|---|
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | Your Twitch application. Share these privately, never in GitHub, chat screenshots or slides. |
| `SESSION_SECRET`, `DATA_KEY` | Generate your own. Run this twice and use one output for each: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `FRONTEND_URL` | `http://localhost:5173` for development, `http://localhost:3000` for one-port mode |

`.env` and `data/` are git-ignored. Every developer has their own and never commits them.

## Running

**Development** (two terminals, frontend hot reload):

```bash
npm run dev                  # backend on http://localhost:3000
cd frontend && npm run dev   # app on http://localhost:5173
```

**One port** (closest to a real deployment). Set `FRONTEND_URL=http://localhost:3000` in `.env`, then:

```bash
npm run build                # builds frontend/dist
npm start                    # app + api on http://localhost:3000
```

**Demo mode** (no Twitch, no backend): `cd frontend && npm run dev:mock`, or click **Try the demo without logging in** on the login page.

### OBS

1. In the app, go to **Overlay setup** and copy the overlay URL.
2. In OBS, add **Sources → Browser**, paste the URL, and set the size to 1920×1080.
3. Add `&widgets=alerts,chat` to the URL to also show chat.
4. On the **Alerts** page, click **Send test to overlay**.

Treat the overlay URL like a password. If it leaks, use **Settings → Regenerate URL**.

## Testing

```bash
npm test             # node:test (encrypted store) + Jest (everything else)
npm run trace        # rebuilds docs/TRACEABILITY.md from the SRS references in the code
```

Tests never read your `.env` or call Twitch. GitHub Actions runs the backend tests and the frontend build on every pull request into `develop` or `main`.

**Live events without viewers:** use the [Twitch CLI](https://github.com/twitchdev/twitch-cli/releases).

1. Add these two lines to your own `.env`:
   ```
   EVENTSUB_WS_URL=ws://127.0.0.1:8080/ws
   EVENTSUB_SUBSCRIPTIONS_URL=http://127.0.0.1:8080/eventsub/subscriptions
   ```
2. Run:
   ```bash
   twitch event websocket start-server
   twitch event trigger channel.follow --transport=websocket   # also channel.cheer, channel.subscribe, ...
   twitch event websocket reconnect                            # tests Twitch's reconnect flow
   ```
3. Remove the two lines afterwards to go back to real Twitch.

Manual test cases are in [docs/QA_CHECKLIST.md](docs/QA_CHECKLIST.md). The requirement-to-code map is in [docs/TRACEABILITY.md](docs/TRACEABILITY.md).

## Project layout

```
src/
  app.js, server.js        express app, http server, websocket upgrades, shutdown
  config/                  .env checks, twitch scopes
  controllers/             request handlers (auth, account, stats, settings, events)
  services/                token manager, helix client, cache, eventsub, overlay hub, channel events
  store/                   encrypted file store
  middleware/              session, security headers, rate limits, errors
  tests/                   jest tests
test/                      node:test tests for the store
frontend/src/
  pages/                   Login, Dashboard, Alerts, Setup, Settings, Overlay
  lib/                     session, live feed, overlay socket, styles, alert settings
  api/                     real backend client + demo mock
scripts/traceability.js    builds docs/TRACEABILITY.md
```

## API

All `/api` routes need a logged-in session cookie. Errors come back as `{ error, message }`, and a `fields` object is included when form fields need fixing.

| Method | Path | What it does |
|---|---|---|
| GET | `/auth/login`, `/auth/callback` | Twitch login |
| POST | `/auth/logout` | Log out of this browser |
| GET | `/api/me` | Channel profile |
| GET | `/api/stats` | Followers, subs, Bits, live status, viewers |
| GET / PUT | `/api/settings` | Stream style and alert settings |
| POST | `/api/alerts/test` | Play a sample alert on open overlays |
| GET | `/api/events/stream` | Live feed, chat and status (server-sent events) |
| GET | `/api/events/status`, `/api/events/recent` | EventSub status, last 50 events |
| POST | `/api/events/replay` | Replay a recent event on the overlay |
| GET / POST | `/api/overlay`, `/api/overlay/regenerate` | Overlay token |
| POST | `/api/account/disconnect` | Revoke Twitch access, keep settings |
| DELETE | `/api/account` | Delete everything |
| WS | `/ws/overlay?token=...` | OBS overlay connection |

## Security notes

- The login cookie is signed, `httpOnly` and `sameSite=lax`. Sessions slide for 7 days and live in memory only.
- Twitch tokens are stored encrypted with AES-256-GCM. They never reach the browser.
- A content security policy only allows scripts from this site. Helmet adds the other security headers.
- Rate limits apply to `/auth` and `/api`. The overlay is limited to 5 connections per channel, and the dashboard stream to 5 tabs per streamer.
- Viewer text is length-limited. React escapes it when showing it.
- EventSub URLs can only point at Twitch or localhost, because the subscription request carries the streamer's token.