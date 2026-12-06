# StreamPulse QA checklist

Manual test cases for the final release. Use them alongside the automated tests (`npm test`, which also runs in GitHub Actions on every PR).

**How to use:** run each case and fill in **Result** (Pass / Fail / Blocked) and **Notes**. For a Fail, write down what happened and open a GitHub issue that names the test ID (for example, "QA-12 fails: …").

**Tester:** ________ **Date:** ________ **Commit** (`git log --oneline -1`): ________ **Browser / OS:** ________

## Setup before testing

1. Pull `develop`, then run `npm run setup` and `npm test`. All suites should pass.
2. `.env` is filled in (see README → Setup). Don't show `.env` or a real overlay URL on screen or in screenshots.
3. Start the app:
   - **Development:** run `npm run dev` in the project root, and in a second terminal run `cd frontend` then `npm run dev`. Open http://localhost:5173.
   - **One port:** set `FRONTEND_URL=http://localhost:3000`, run `npm run build`, then `npm start`. Open http://localhost:3000.
4. Several cases use the Twitch CLI. Add the two `EVENTSUB_` lines (README → Testing), run `twitch event websocket start-server`, and restart the backend.

---

## A. Login and session

| ID | SRS | Steps | Expected | Result | Notes |
|---|---|---|---|---|---|
| QA-01 | 3.1.1 | Click **Log in with Twitch** and approve | Twitch consent screen, then back on the Dashboard with your name and picture | | |
| QA-02 | 3.1.6 | Start a login, then press **Cancel** on Twitch | Login page says you cancelled, no error page | | |
| QA-03 | 3.1.6 | Start a login in two tabs and finish the older one | Login page says the login expired, try again works | | |
| QA-04 | 3.1.5 | Click **Log out** | Back on the login page; going to `/dashboard` sends you to login | | |
| QA-05 | 3.1.7 | Log in, stop the backend, delete `data/store.enc`, start the backend, refresh | Sent to the login page with a plain message, no crash | | |
| QA-06 | 4.1 | Click **Log in with Twitch** more than 10 times within a minute | Login page says "Too many login attempts" | | |

## B. Dashboard stats

| ID | SRS | Steps | Expected | Result | Notes |
|---|---|---|---|---|---|
| QA-07 | 3.2.2 | Open the Dashboard while offline | Status pill says **Offline**, Viewers says "Shown while live" | | |
| QA-08 | 3.2.2 | Go live on Twitch (a short test stream is fine) | Within about 30 s the pill says **LIVE** with a running timer and a viewer count | | |
| QA-09 | 3.2.3 | Compare Followers with your Twitch channel | Same number, with "Updated …" under it | | |
| QA-10 | 3.2.3 | Non-Affiliate account: look at Subscribers and Bits | Both show "—" and "Needs Affiliate or Partner" | | |

## C. Live feed, chat and connection

| ID | SRS | Steps | Expected | Result | Notes |
|---|---|---|---|---|---|
| QA-11 | 3.2.4 | Look at the connection pill after login | **Connected** (green) | | |
| QA-12 | 3.3.1 | CLI: `twitch event trigger channel.follow --transport=websocket` | A follow appears at the top of **Activity** within 1 s | | |
| QA-13 | 3.4.1 | Type a message in your own Twitch chat | It appears in **Chat** within 1 s, and msg/min goes up | | |
| QA-14 | 3.4.2 | Send several chat messages over a minute | msg/min matches the messages in the last minute, and the graph moves | | |
| QA-15 | 3.2.5 | Stop the backend (Ctrl+C), wait, then start it again | Pill goes **Reconnecting**, then **Connected**; the feed and chat are still there | | |
| QA-16 | 3.2.5 | Turn Wi-Fi off for about 30 s, then back on | **Reconnecting**, then **Connected**, plus the yellow "connection dropped" banner | | |
| QA-17 | 3.2.4 | Refresh the Dashboard after QA-12 and QA-13 | The recent events and chat lines are still shown | | |

## D. Alerts and overlay

| ID | SRS | Steps | Expected | Result | Notes |
|---|---|---|---|---|---|
| QA-18 | 3.3.2 | **Overlay setup → Copy**, then add it to OBS as a Browser source (1920×1080) | OBS shows a fully transparent source | | |
| QA-19 | 3.3.8 | **Alerts → Send test to overlay** | The alert plays in OBS; the page says "Test alert sent to 1 overlay" | | |
| QA-20 | 3.3.8 | Close OBS, then **Send test to overlay** | The page says "No overlay is open …" | | |
| QA-21 | 3.3.5 | Change the follow message and duration, **Save**, then run QA-12 | OBS shows the new text for the new duration | | |
| QA-22 | 3.3.4 | Turn the Follows alert **off**, **Save**, then run QA-12 | Nothing plays in OBS, but the follow still shows in Activity | | |
| QA-23 | 3.3.5 | Type an empty message or one longer than 200 characters | Save is disabled and the field shows a plain message | | |
| QA-24 | 3.3.6 | Change settings in one browser, then log in from another browser | The same settings and stream style are there | | |
| QA-25 | 3.3.3 | **Settings → change style** while OBS is open | OBS switches style without a new URL | | |
| QA-26 | 3.3.7 | Trigger 3 alerts quickly (CLI follow, cheer, subscribe) | They play one after another, never overlapping | | |
| QA-27 | 3.3.9 | Add `&widgets=alerts,chat` to the OBS URL and chat on Twitch | Chat lines show on stream and fade after about 20 s | | |
| QA-28 | 3.3.8 | Click ▶ on an Activity item | That event replays in OBS | | |
| QA-29 | 3.3.1 | CLI: `twitch event websocket reconnect`, then trigger a follow | The backend logs "moved to the new connection", and the alert still plays | | |

## E. Account and privacy

| ID | SRS | Steps | Expected | Result | Notes |
|---|---|---|---|---|---|
| QA-30 | 3.5.4 | **Settings → Regenerate URL** while OBS is open | The old OBS source stops; the new URL works | | |
| QA-31 | 3.5.5 | **Settings → Disconnect** | Logged out; Twitch → Settings → Connections no longer lists the app. Log in again and the settings are still there | | |
| QA-32 | 3.5.6 | **Settings → Delete everything** | Logged out; logging in again starts with the default settings and a new overlay URL | | |
| QA-33 | 3.5.5 | Remove the app in Twitch → Settings → Connections while the Dashboard is open | Within a few seconds the Dashboard shows "Log in again for live events" | | |

## F. Security and quality

| ID | SRS | Steps | Expected | Result | Notes |
|---|---|---|---|---|---|
| QA-34 | 4.1 | Open `/api/me` in a private window | JSON `SESSION_EXPIRED`, no data | | |
| QA-35 | 4.1 | Open the overlay URL with one character changed | Overlay stays empty; the backend refuses the connection | | |
| QA-36 | 4.1 | DevTools → Application → Cookies | `sid` is HttpOnly; no Twitch token appears anywhere in the browser | | |
| QA-37 | 4.1 | Open `data/store.enc` in a text editor | Unreadable (encrypted), with no tokens or names visible | | |
| QA-38 | 4.3 | Development mode: stop only the backend, then reload the Dashboard | A plain error card with a message, not a blank page or a stack trace | | |
| QA-39 | — | Try all 5 stream styles on Dashboard, Alerts and Overlay | Text is readable and nothing overlaps in every style | | |
| QA-40 | — | Demo mode: **Try the demo without logging in** | Fake events and chat appear; **Drop connection** shows the banner | | |

---

**Summary:** Passed ___ / 40   Failed ___   Blocked ___

**Sign-off (QA):** ____________________