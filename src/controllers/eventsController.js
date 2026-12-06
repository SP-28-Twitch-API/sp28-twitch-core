const eventSub = require('../services/eventSub');
const channelEvents = require('../services/channelEvents');
const overlayHub = require('../services/overlayHub');
const settingsService = require('../services/settingsService');
const sessionStore = require('../services/sessionStore');
const userStore = require('../store/userStore');
const { AppError } = require('../utils/errors');

const MAX_FEEDS_PER_USER = 5; // dashboard tabs per streamer
const HEARTBEAT_MS = 25 * 1000; // keeps proxies from closing a quiet stream, also re-checks the login
const openFeeds = new Map(); // broadcasterId -> number of open streams

const liveStatus = (id) => ({ ...eventSub.status(id), overlays: overlayHub.count(id) });

// GET /api/events/status: is the live twitch connection up, which event types are on (srs 3.3.1)
exports.getStatus = (req, res) => {
  res.json(liveStatus(req.user.broadcasterId));
};

// GET /api/events/recent: last 50 live events, newest first
exports.getRecent = (req, res) => {
  res.json({ events: channelEvents.recent(req.user.broadcasterId) });
};

// GET /api/events/stream: server-sent events for the dashboard (srs 3.2.4, 3.2.5, 3.4.1)
// first 'hello' has the status plus recent events and chat, then event / chat / status / stream as they happen
// the browser's EventSource reconnects by itself, and every reconnect gets a fresh hello so nothing kept is missed
exports.stream = (req, res) => {
  const id = req.user.broadcasterId;
  const open = openFeeds.get(id) || 0;
  if (open >= MAX_FEEDS_PER_USER) throw new AppError('RATE_LIMITED', `too many live feeds for ${id}`);
  openFeeds.set(id, open + 1);

  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no' // no buffering if this ever sits behind nginx
  });
  res.flushHeaders();

  const send = (kind, data) => res.write(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`);
  res.write('retry: 3000\n\n'); // browser waits 3s before reconnecting
  send('hello', { status: liveStatus(id), events: channelEvents.recent(id), chat: channelEvents.recentChat(id) });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
    const left = (openFeeds.get(id) || 1) - 1;
    if (left > 0) openFeeds.set(id, left);
    else openFeeds.delete(id);
    res.end();
  };

  const unsubscribe = channelEvents.subscribe(id, (kind, data) => {
    send(kind, kind === 'status' ? { ...data, overlays: overlayHub.count(id) } : data);
    if (kind === 'ended') close(); // disconnected or deleted
  });

  // logged out in another tab or twitch access ended: stop streaming to this browser
  const heartbeat = setInterval(() => {
    const user = userStore.get(id);
    if (!sessionStore.get(req.sessionId) || !user || !user.tokens) {
      send('ended', { reason: 'logged_out' });
      close();
      return;
    }
    res.write(': ping\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();

  res.on('close', close); // tab closed or network gone
};

// POST /api/events/replay { id }: play a recent real event on the overlay again (srs 3.3.8)
exports.replay = (req, res) => {
  const id = req.user.broadcasterId;
  const eventId = req.body && req.body.id;
  const event = channelEvents.recent(id).find((e) => e.id === eventId);
  if (!event) throw new AppError('INVALID_INPUT', `no recent event ${eventId}`, { id: 'That event is no longer in the recent list.' });

  const settings = { ...settingsService.current(userStore.get(id)).alerts[event.type], enabled: true };
  const delivered = overlayHub.send(id, { type: 'alert', event: { ...event, id: `${event.id}-replay-${Date.now()}` }, settings });
  res.json({ delivered });
};