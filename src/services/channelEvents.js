const { EventEmitter } = require('events');
const overlayHub = require('./overlayHub');
const settingsService = require('./settingsService');
const statsService = require('./statsService');
const userStore = require('../store/userStore');

// turns twitch eventsub notifications into our alert events and sends them on (srs 3.3.1, 3.3.3)
// 'event' (broadcasterId, event): a new alert-worthy event, the dashboard feed listens in step 8
// 'stream' (broadcasterId, { isLive }): went live or offline
const RECENT_MAX = 50; // per channel, memory only, cleared on disconnect
const TEXT_MAX = 500; // twitch chat messages are capped lower anyway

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
  }

  // one eventsub notification for one streamer, returns the alert event (or null)
  publish(broadcasterId, twitchType, payload, messageId) {
    const id = String(broadcasterId);
    if (STAT_FOR[twitchType]) statsService.invalidate(id, STAT_FOR[twitchType]);

    if (twitchType === 'stream.online' || twitchType === 'stream.offline') {
      this.emit('stream', id, { isLive: twitchType === 'stream.online' });
      return null;
    }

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
    return event;
  }

  recent(broadcasterId) {
    return this.recentByChannel.get(String(broadcasterId)) || [];
  }

  forget(broadcasterId) {
    this.recentByChannel.delete(String(broadcasterId));
  }
}

module.exports = new ChannelEvents();
module.exports.NORMALIZE = NORMALIZE;