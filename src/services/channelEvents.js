const { EventEmitter } = require('events');
const overlayHub = require('./overlayHub');
const settingsService = require('./settingsService');
const statsService = require('./statsService');
const userStore = require('../store/userStore');

// turns twitch eventsub notifications into our alert events and chat lines and sends them on (srs 3.3.1, 3.3.3, 3.4.1)
// subscribe(id, fn) gets fn(kind, data) for one channel only, kinds: event, chat, stream, status, ended
// 'event' / 'stream' are also emitted on the emitter for code that wants every channel
const RECENT_MAX = 50; // alert events per channel, memory only, cleared on disconnect
const CHAT_MAX = 50; // chat lines per channel so a refreshed dashboard isn't empty, memory only
const TEXT_MAX = 500; // twitch chat messages are capped lower anyway

// twitch sends an empty color for chatters who never picked one, give them a steady one from their name
const CHAT_COLORS = ['#ff7eb6', '#7ee0ff', '#b9a6ff', '#ffd166', '#06d6a0', '#ff9f43', '#9be15d', '#f78fb3'];
const colorFor = (name) => CHAT_COLORS[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % CHAT_COLORS.length];

const TIERS = { 1000: 1, 2000: 2, 3000: 3 };
const tierOf = (tier) => TIERS[tier] || 1;
const text = (value) => (typeof value === 'string' ? value.slice(0, TEXT_MAX) : '');
const nameOf = (e) => (e.is_anonymous ? 'Anonymous' : e.user_name || e.user_login || 'Someone');

// twitch subscription type --> our event (same shape as the demo and sample events), null = not an alert
const NORMALIZE = {
  'channel.follow': (e) => ({ type: 'follow', user: nameOf(e) }),
  // gifted subs also send one channel.subscribe per recipient, the gift alert already covers those
  'channel.subscribe': (e) => (e.is_gift ? null : { type: 'sub', user: nameOf(e), tier: tierOf(e.tier) }),
  'channel.subscription.message': (e) => ({
    type: 'resub',
    user: nameOf(e),
    tier: tierOf(e.tier),
    months: e.cumulative_months || e.duration_months || 1,
    message: text(e.message && e.message.text)
  }),
  'channel.subscription.gift': (e) => ({ type: 'gift', user: nameOf(e), amount: e.total || 1, tier: tierOf(e.tier) }),
  'channel.cheer': (e) => ({ type: 'cheer', user: nameOf(e), amount: e.bits || 0, message: text(e.message) }),
  'channel.channel_points_custom_reward_redemption.add': (e) => ({
    type: 'redemption',
    user: nameOf(e),
    reward: text(e.reward && e.reward.title) || 'a reward',
    message: text(e.user_input)
  })
};

// which dashboard number each event changes, so the stats cache is dropped right away
const STAT_FOR = {
  'channel.follow': 'followers',
  'channel.subscribe': 'subscribers',
  'channel.subscription.message': 'subscribers',
  'channel.subscription.gift': 'subscribers',
  'channel.cheer': 'bits',
  'stream.online': 'stream',
  'stream.offline': 'stream'
};

class ChannelEvents extends EventEmitter {
  constructor() {
    super();
    this.recentByChannel = new Map(); // broadcasterId -> newest first
    this.chatByChannel = new Map(); // broadcasterId -> oldest first
    this.subscribers = new Map(); // broadcasterId -> Set of fn(kind, data)
  }

  // listen to one channel, returns the unsubscribe function (each open dashboard tab is one subscriber)
  subscribe(broadcasterId, fn) {
    const id = String(broadcasterId);
    if (!this.subscribers.has(id)) this.subscribers.set(id, new Set());
    this.subscribers.get(id).add(fn);
    return () => {
      const set = this.subscribers.get(id);
      if (!set) return;
      set.delete(fn);
      if (!set.size) this.subscribers.delete(id);
    };
  }

  notify(broadcasterId, kind, data) {
    for (const fn of this.subscribers.get(String(broadcasterId)) || []) {
      try {
        fn(kind, data);
      } catch (err) {
        console.error('[ChannelEvents] subscriber failed:', err.message);
      }
    }
  }

  // one eventsub notification for one streamer, returns the alert event or chat line (or null)
  publish(broadcasterId, twitchType, payload, messageId) {
    const id = String(broadcasterId);
    if (STAT_FOR[twitchType]) statsService.invalidate(id, STAT_FOR[twitchType]);

    if (twitchType === 'stream.online' || twitchType === 'stream.offline') {
      const live = { isLive: twitchType === 'stream.online' };
      this.emit('stream', id, live);
      this.notify(id, 'stream', live);
      return null;
    }
    if (twitchType === 'channel.chat.message') return this.publishChat(id, payload, messageId);

    const normalize = NORMALIZE[twitchType];
    const base = normalize && payload ? normalize(payload) : null;
    if (!base) return null;

    // twitch's message id is unique, the overlay uses it to ignore repeats
    const event = { ...base, id: messageId, ts: Date.now() };
    const recent = [event, ...(this.recentByChannel.get(id) || [])].slice(0, RECENT_MAX);
    this.recentByChannel.set(id, recent);

    // the overlay skips types the streamer turned off (settings.enabled false)
    const settings = settingsService.current(userStore.get(id)).alerts[event.type];
    overlayHub.send(id, { type: 'alert', event, settings });
    this.emit('event', id, event);
    this.notify(id, 'event', event);
    return event;
  }

  // channel.chat.message --> { id, user, color, text, ts } for the dashboard and the overlay chat widget
  publishChat(id, payload, messageId) {
    const body = text(payload && payload.message && payload.message.text).trim();
    if (!body) return null;
    const user = (payload.chatter_user_name || payload.chatter_user_login || 'someone').slice(0, 50);
    const color = /^#[0-9a-f]{6}$/i.test(payload.color || '') ? payload.color : colorFor(user);
    const message = { id: messageId, user, color, text: body, ts: Date.now() };

    const chat = [...(this.chatByChannel.get(id) || []), message].slice(-CHAT_MAX);
    this.chatByChannel.set(id, chat);
    overlayHub.send(id, { type: 'chat', message });
    this.notify(id, 'chat', message);
    return message;
  }

  recent(broadcasterId) {
    return this.recentByChannel.get(String(broadcasterId)) || [];
  }

  recentChat(broadcasterId) {
    return this.chatByChannel.get(String(broadcasterId)) || [];
  }

  // disconnect / delete: drop everything kept for this channel and close its open dashboard feeds
  forget(broadcasterId, reason = 'disconnected') {
    const id = String(broadcasterId);
    this.recentByChannel.delete(id);
    this.chatByChannel.delete(id);
    this.notify(id, 'ended', { reason });
  }
}

module.exports = new ChannelEvents();
module.exports.NORMALIZE = NORMALIZE;