const WebSocket = require('ws');
const env = require('../config/env');
const helix = require('./helixClient');
const tokenManager = require('./tokenManager');
const channelEvents = require('./channelEvents');
const userStore = require('../store/userStore');

// one eventsub websocket per streamer, twitch pushes follows, subs, cheers to it (srs 3.3.1, sdd 5.2)
// connect -> welcome (session id) -> create subscriptions within 10 sec -> notifications
// keepalive: no message for keepalive_timeout_seconds means the line is dead, reconnect
// session_reconnect: twitch moves us to a new url, subscriptions carry over

// what we listen for, monetized = affiliate/partner only (needs the scopes from srs 3.1.3)
const SUBSCRIPTIONS = [
  { name: 'follow', type: 'channel.follow', version: '2', condition: (id) => ({ broadcaster_user_id: id, moderator_user_id: id }) },
  { name: 'stream_online', type: 'stream.online', version: '1', condition: (id) => ({ broadcaster_user_id: id }) },
  { name: 'stream_offline', type: 'stream.offline', version: '1', condition: (id) => ({ broadcaster_user_id: id }) },
  // chat read as the streamer themselves (user:read:chat), works for every channel type (srs 3.4.1)
  { name: 'chat', type: 'channel.chat.message', version: '1', condition: (id) => ({ broadcaster_user_id: id, user_id: id }) },
  { name: 'sub', type: 'channel.subscribe', version: '1', monetized: true, condition: (id) => ({ broadcaster_user_id: id }) },
  { name: 'resub', type: 'channel.subscription.message', version: '1', monetized: true, condition: (id) => ({ broadcaster_user_id: id }) },
  { name: 'gift', type: 'channel.subscription.gift', version: '1', monetized: true, condition: (id) => ({ broadcaster_user_id: id }) },
  { name: 'cheer', type: 'channel.cheer', version: '1', monetized: true, condition: (id) => ({ broadcaster_user_id: id }) },
  {
    name: 'redemption',
    type: 'channel.channel_points_custom_reward_redemption.add',
    version: '1',
    monetized: true,
    condition: (id) => ({ broadcaster_user_id: id })
  }
];

const SEEN_MAX = 500; // twitch can resend a message, remember recent ids
const MAX_AGE_MS = 10 * 60 * 1000; // twitch's advice: ignore notifications older than 10 minutes
const MAX_BACKOFF_MS = 60 * 1000;

const subscriptionStatus = (err) => {
  const status = err.response && err.response.status;
  if (status === 409) return 'enabled'; // already exists on this session
  if (err.reason === 'missing_permission' || status === 401 || status === 403) return 'missing_permission';
  if (status === 429 || err.reason === 'busy') return 'busy';
  return 'failed';
};

class Connection {
  constructor(broadcasterId, options) {
    this.id = String(broadcasterId);
    this.options = options;
    this.state = 'idle'; // connecting, connected, reconnecting, stopped, needs_login
    this.ws = null; // the live socket
    this.pending = null; // socket opened for session_reconnect, waiting for its welcome
    this.sessionId = null;
    this.subscriptions = {};
    this.seen = new Set();
    this.seenOrder = [];
    this.attempt = 0;
    this.retryTimer = null;
    this.keepaliveTimer = null;
    this.keepaliveMs = 10 * 1000;
    this.lastEventAt = null;
    this.connectedAt = null;
    this.lastGapAt = null; // when a dropped connection came back, events in between are lost
    this.everConnected = false;
  }

  // every state change goes to open dashboards right away
  setState(state) {
    this.state = state;
    channelEvents.notify(this.id, 'status', this.status());
  }

  log(message) {
    if (this.options.log) console.log(`[EventSub] ${this.id}: ${message}`);
  }

  start() {
    this.setState('connecting');
    this.open(this.options.wsUrl);
  }

  // url is twitch's (or the cli mock's) eventsub websocket
  open(url, { forReconnect = false } = {}) {
    const ws = new WebSocket(url);
    if (forReconnect) this.pending = ws;
    else this.ws = ws;

    ws.on('message', (raw) => this.onMessage(ws, raw));
    ws.on('close', (code) => this.onClose(ws, code));
    ws.on('error', (err) => this.log(`socket error: ${err.message}`));
  }

  onMessage(ws, raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const meta = message.metadata || {};
    const payload = message.payload || {};
    if (ws === this.ws) this.armKeepalive();

    switch (meta.message_type) {
      case 'session_welcome':
        this.onWelcome(ws, payload.session || {});
        break;
      case 'session_keepalive':
        break;
      case 'notification':
        if (ws === this.ws || ws === this.pending) this.onNotification(meta, payload);
        break;
      case 'session_reconnect':
        if (ws === this.ws && payload.session && payload.session.reconnect_url) {
          this.log('twitch asked us to move to a new connection');
          this.open(payload.session.reconnect_url, { forReconnect: true });
        }
        break;
      case 'revocation':
        this.onRevocation(payload.subscription || {});
        break;
      default:
        break;
    }
  }

  onWelcome(ws, session) {
    this.keepaliveMs = (Number(session.keepalive_timeout_seconds) || 10) * 1000 + this.options.keepaliveGraceMs;
    this.sessionId = session.id;
    this.attempt = 0;
    this.connectedAt = new Date().toISOString();

    if (ws === this.pending) {
      // moved to twitch's new connection: swap, close the old one, subscriptions are already there
      const old = this.ws;
      this.ws = ws;
      this.pending = null;
      if (old) old.close(1000);
      this.setState('connected');
      this.armKeepalive();
      this.log('moved to the new connection');
      return;
    }

    // a brand new session after a drop: twitch doesn't resend what happened in between
    if (this.everConnected) this.lastGapAt = new Date().toISOString();
    this.everConnected = true;
    this.setState('connected');
    this.armKeepalive();
    this.subscribeAll(session.id);
  }

  // twitch closes a connection with no subscriptions after 10s, so this runs right after welcome
  async subscribeAll(sessionId) {
    const user = userStore.get(this.id);
    const monetized = Boolean(user && user.profile && user.profile.broadcasterType);
    const results = {};

    await Promise.all(SUBSCRIPTIONS.map(async (sub) => {
      if (sub.monetized && !monetized) {
        results[sub.name] = 'not_affiliate';
        return;
      }
      try {
        await helix.post(this.id, this.options.subscriptionsUrl, {
          type: sub.type,
          version: sub.version,
          condition: sub.condition(this.id),
          transport: { method: 'websocket', session_id: sessionId }
        });
        results[sub.name] = 'enabled';
      } catch (err) {
        if (err.code === 'REAUTH_REQUIRED') {
          results[sub.name] = 'needs_login';
          return;
        }
        results[sub.name] = subscriptionStatus(err);
        this.log(`${sub.type} not enabled: ${results[sub.name]}`);
      }
    }));

    if (sessionId !== this.sessionId) return; // reconnected while we were subscribing
    this.subscriptions = results;
    if (Object.values(results).includes('needs_login')) {
      this.log('twitch access ended, stopping until they log in again');
      this.stop('needs_login');
      return;
    }
    const enabled = Object.values(results).filter((s) => s === 'enabled').length;
    this.log(`listening, ${enabled}/${SUBSCRIPTIONS.length} event types enabled`);
    channelEvents.notify(this.id, 'status', this.status());
  }

  onNotification(meta, payload) {
    if (!meta.message_id || this.seen.has(meta.message_id)) return;
    this.seen.add(meta.message_id);
    this.seenOrder.push(meta.message_id);
    if (this.seenOrder.length > SEEN_MAX) this.seen.delete(this.seenOrder.shift());

    const sentAt = Date.parse(meta.message_timestamp);
    if (Number.isFinite(sentAt) && Date.now() - sentAt > MAX_AGE_MS) return;

    this.lastEventAt = new Date().toISOString();
    channelEvents.publish(this.id, meta.subscription_type, payload.event, meta.message_id);
  }

  onRevocation(subscription) {
    const sub = SUBSCRIPTIONS.find((s) => s.type === subscription.type);
    if (sub) this.subscriptions[sub.name] = `revoked: ${subscription.status}`;
    this.log(`${subscription.type} revoked (${subscription.status})`);

    // the streamer removed our app in their twitch settings: tokens are dead, stop and log them out
    if (subscription.status === 'authorization_revoked' || subscription.status === 'user_removed') {
      tokenManager.endSession(this.id);
      this.stop('needs_login');
    }
  }

  // no message (keepalive or event) in time means the line is dead
  armKeepalive() {
    clearTimeout(this.keepaliveTimer);
    this.keepaliveTimer = setTimeout(() => {
      this.log('no keepalive from twitch, reconnecting');
      if (this.ws) this.ws.terminate();
    }, this.keepaliveMs);
    this.keepaliveTimer.unref();
  }

  onClose(ws, code) {
    if (ws === this.pending) {
      this.pending = null; // the move failed, the old connection is still up for now
      return;
    }
    if (ws !== this.ws || this.state === 'stopped' || this.state === 'needs_login') return;

    // unexpected close: new connection means a new session, subscriptions are made again
    clearTimeout(this.keepaliveTimer);
    this.ws = null;
    this.sessionId = null;
    this.setState('reconnecting');
    const wait = Math.min(MAX_BACKOFF_MS, this.options.backoffMs * 2 ** this.attempt);
    this.attempt += 1;
    this.log(`connection closed (${code}), retrying in ${Math.round(wait / 1000)}s`);
    this.retryTimer = setTimeout(() => this.open(this.options.wsUrl), wait);
    this.retryTimer.unref();
  }

  stop(state = 'stopped') {
    this.setState(state); // first, so the close events below know this was on purpose
    clearTimeout(this.retryTimer);
    clearTimeout(this.keepaliveTimer);
    for (const ws of [this.ws, this.pending]) if (ws) ws.terminate();
    this.ws = null;
    this.pending = null;
    this.sessionId = null;
  }

  status() {
    return {
      state: this.state,
      subscriptions: { ...this.subscriptions },
      connectedAt: this.connectedAt,
      lastEventAt: this.lastEventAt,
      lastGapAt: this.lastGapAt,
      mock: Boolean(this.options.mock)
    };
  }
}

class EventSubManager {
  constructor(options = {}) {
    this.options = {
      enabled: true,
      wsUrl: 'wss://eventsub.wss.twitch.tv/ws',
      subscriptionsUrl: 'https://api.twitch.tv/helix/eventsub/subscriptions',
      backoffMs: 1000,
      keepaliveGraceMs: 5000,
      log: true,
      ...options
    };
    this.connections = new Map();
  }

  // start listening for one streamer (login, server start), does nothing if already running
  start(broadcasterId) {
    if (!this.options.enabled) return null;
    const id = String(broadcasterId);
    const existing = this.connections.get(id);
    if (existing && !['stopped', 'needs_login'].includes(existing.state)) return existing;

    const connection = new Connection(id, this.options);
    this.connections.set(id, connection);
    connection.start();
    return connection;
  }

  // every streamer who still has tokens, called once when the server starts
  startAll() {
    if (!this.options.enabled) return;
    for (const user of userStore.list()) if (user.tokens) this.start(user.broadcasterId);
  }

  // disconnect, delete account (srs 3.5.5, 3.5.6)
  stop(broadcasterId) {
    const id = String(broadcasterId);
    const connection = this.connections.get(id);
    if (connection) connection.stop();
    this.connections.delete(id);
  }

  stopAll() {
    for (const id of [...this.connections.keys()]) this.stop(id);
  }

  status(broadcasterId) {
    const connection = this.connections.get(String(broadcasterId));
    if (connection) return connection.status();
    return {
      state: this.options.enabled ? 'stopped' : 'disabled',
      subscriptions: {},
      connectedAt: null,
      lastEventAt: null,
      lastGapAt: null,
      mock: Boolean(this.options.mock)
    };
  }
}

module.exports = new EventSubManager({
  enabled: env.eventSub.enabled,
  wsUrl: env.eventSub.wsUrl,
  subscriptionsUrl: env.eventSub.subscriptionsUrl,
  mock: env.eventSub.mock
});
module.exports.EventSubManager = EventSubManager;
module.exports.SUBSCRIPTIONS = SUBSCRIPTIONS;