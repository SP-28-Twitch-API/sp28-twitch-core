// Twitch EventSub payloads --> StreamPulse alert events (SRS 3.3.1, 3.3.3, 3.3.4)
const userStore = require('../store/userStore');
const overlayHub = require('../services/overlayHub');
const statsService = require('../services/statsService');
const settingsService = require('../services/settingsService');
const channelEvents = require('../services/channelEvents');

let push;
let invalidate;

const makeUser = (id) => userStore.upsert(id, { profile: { login: `s${id}`, displayName: `S${id}`, broadcasterType: 'affiliate' } });

beforeEach(() => {
  push = jest.spyOn(overlayHub, 'send').mockReturnValue(1);
  invalidate = jest.spyOn(statsService, 'invalidate');
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('channelEvents.publish', () => {
  test('follow', () => {
    makeUser('1');
    const event = channelEvents.publish('1', 'channel.follow', { user_name: 'Kavi', user_login: 'kavi' }, 'm1');
    expect(event).toMatchObject({ id: 'm1', type: 'follow', user: 'Kavi' });
    expect(invalidate).toHaveBeenCalledWith('1', 'followers');
  });

  test('new sub with tier, gifted subs are left to the gift alert', () => {
    makeUser('2');
    expect(channelEvents.publish('2', 'channel.subscribe', { user_name: 'Jonah', tier: '2000', is_gift: false }, 'm2'))
      .toMatchObject({ type: 'sub', user: 'Jonah', tier: 2 });
    expect(channelEvents.publish('2', 'channel.subscribe', { user_name: 'Lucky', tier: '1000', is_gift: true }, 'm3')).toBeNull();
    expect(push).toHaveBeenCalledTimes(1);
  });

  test('resub keeps months and the message', () => {
    makeUser('3');
    const event = channelEvents.publish('3', 'channel.subscription.message', {
      user_name: 'Emir', tier: '1000', cumulative_months: 14, message: { text: 'Still here!' }
    }, 'm4');
    expect(event).toMatchObject({ type: 'resub', user: 'Emir', tier: 1, months: 14, message: 'Still here!' });
  });

  test('gift subs and anonymous gifts', () => {
    makeUser('4');
    expect(channelEvents.publish('4', 'channel.subscription.gift', { user_name: 'Santa', total: 5, tier: '1000', is_anonymous: false }, 'm5'))
      .toMatchObject({ type: 'gift', user: 'Santa', amount: 5 });
    expect(channelEvents.publish('4', 'channel.subscription.gift', { user_name: null, total: 1, tier: '3000', is_anonymous: true }, 'm6'))
      .toMatchObject({ type: 'gift', user: 'Anonymous', amount: 1, tier: 3 });
  });

  test('cheers, including anonymous ones', () => {
    makeUser('5');
    expect(channelEvents.publish('5', 'channel.cheer', { user_name: 'BitFan', bits: 500, message: 'Cheer500 GG', is_anonymous: false }, 'm7'))
      .toMatchObject({ type: 'cheer', user: 'BitFan', amount: 500, message: 'Cheer500 GG' });
    expect(channelEvents.publish('5', 'channel.cheer', { user_name: null, bits: 100, message: '', is_anonymous: true }, 'm8').user)
      .toBe('Anonymous');
    expect(invalidate).toHaveBeenCalledWith('5', 'bits');
  });

  test('channel point redemptions use the reward title and what the viewer typed', () => {
    makeUser('6');
    const event = channelEvents.publish('6', 'channel.channel_points_custom_reward_redemption.add', {
      user_name: 'HydroHomie', user_input: 'drink water', reward: { title: 'Hydrate!', cost: 500 }
    }, 'm9');
    expect(event).toMatchObject({ type: 'redemption', user: 'HydroHomie', reward: 'Hydrate!', message: 'drink water' });
  });

  test('sends the alert to the overlay with that type\'s saved settings', () => {
    makeUser('7');
    settingsService.save('7', { alerts: { follow: { enabled: false } } });
    channelEvents.publish('7', 'channel.follow', { user_name: 'Quiet' }, 'm10');

    const [id, message] = push.mock.calls[0];
    expect(id).toBe('7');
    expect(message.type).toBe('alert');
    expect(message.settings.enabled).toBe(false); // the overlay skips it, the dashboard feed still lists it
  });

  test('going live or offline refreshes the stats but is not an alert', () => {
    makeUser('8');
    const seen = jest.fn();
    channelEvents.on('stream', seen);

    expect(channelEvents.publish('8', 'stream.online', { type: 'live' }, 'm11')).toBeNull();
    expect(invalidate).toHaveBeenCalledWith('8', 'stream');
    expect(seen).toHaveBeenCalledWith('8', { isLive: true });
    expect(push).not.toHaveBeenCalled();
    channelEvents.removeListener('stream', seen);
  });

  test('unknown event types and empty payloads are ignored', () => {
    makeUser('9');
    expect(channelEvents.publish('9', 'channel.ban', { user_name: 'x' }, 'm12')).toBeNull();
    expect(channelEvents.publish('9', 'channel.follow', undefined, 'm13')).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  test('recent keeps the newest 50 per channel, forget clears them', () => {
    makeUser('10');
    for (let i = 0; i < 55; i += 1) channelEvents.publish('10', 'channel.follow', { user_name: `F${i}` }, `r${i}`);
    expect(channelEvents.recent('10')).toHaveLength(50);
    expect(channelEvents.recent('10')[0].user).toBe('F54');
    channelEvents.forget('10');
    expect(channelEvents.recent('10')).toHaveLength(0);
  });

  test('very long viewer text is cut to 500 characters', () => {
    makeUser('11');
    const event = channelEvents.publish('11', 'channel.cheer', { user_name: 'Long', bits: 1, message: 'x'.repeat(2000) }, 'm14');
    expect(event.message).toHaveLength(500);
  });


    test('chat lines get a color, go to the overlay chat widget and are kept (last 50)', () => {
    makeUser('12');
    const line = channelEvents.publish('12', 'channel.chat.message', {
      chatter_user_name: 'Kavi', color: '#1E90FF', message: { text: 'gg wp' }
    }, 'c1');
    expect(line).toMatchObject({ id: 'c1', user: 'Kavi', color: '#1E90FF', text: 'gg wp' });
    expect(push).toHaveBeenCalledWith('12', { type: 'chat', message: line });

    const plain = channelEvents.publish('12', 'channel.chat.message', { chatter_user_name: 'NoColor', color: '', message: { text: 'hi' } }, 'c2');
    expect(plain.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(channelEvents.publish('12', 'channel.chat.message', { chatter_user_name: 'x', message: { text: '   ' } }, 'c3')).toBeNull();

    for (let i = 0; i < 60; i += 1) channelEvents.publish('12', 'channel.chat.message', { chatter_user_name: 'spam', message: { text: `m${i}` } }, `s${i}`);
    expect(channelEvents.recentChat('12')).toHaveLength(50);
    expect(channelEvents.recentChat('12')[49].text).toBe('m59'); // oldest first, newest last
  });

  test('subscribers only hear their own channel, forget() tells them the feed ended', () => {
    makeUser('13');
    const mine = jest.fn();
    const other = jest.fn();
    const stopMine = channelEvents.subscribe('13', mine);
    const stopOther = channelEvents.subscribe('14', other);

    const event = channelEvents.publish('13', 'channel.follow', { user_name: 'Viewer' }, 'f1');
    channelEvents.forget('13', 'deleted');

    expect(mine).toHaveBeenCalledWith('event', event);
    expect(mine).toHaveBeenCalledWith('ended', { reason: 'deleted' });
    expect(other).not.toHaveBeenCalled();
    expect(channelEvents.recentChat('13')).toHaveLength(0);
    stopMine();
    stopOther();
  });

  test('a subscriber that throws does not break the others', () => {
    makeUser('15');
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const good = jest.fn();
    const stopBad = channelEvents.subscribe('15', () => { throw new Error('boom'); });
    const stopGood = channelEvents.subscribe('15', good);
    channelEvents.publish('15', 'channel.follow', { user_name: 'Still' }, 'f2');
    expect(good).toHaveBeenCalledTimes(1);
    stopBad();
    stopGood();
  });
});