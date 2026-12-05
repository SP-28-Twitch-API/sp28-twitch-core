// Channel stats from Helix (SRS 3.2.2, 3.2.3, SDD 5.1, 5.3, 5.4), Twitch calls mocked.
jest.mock('axios');

const axios = require('axios');
const userStore = require('../store/userStore');
const cache = require('../services/cacheManager');
const statsService = require('../services/statsService');

const HELIX = 'https://api.twitch.tv/helix';
const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';

const ok = (data, headers = {}) => Promise.resolve({ data, headers });
const fail = (status, data = {}) =>
  Promise.reject(Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data, headers: {} } }));

const LIVE = { viewer_count: 42, started_at: '2026-12-01T18:00:00Z', title: 'Any% practice', game_name: 'Celeste' };
const DEFAULTS = {
  '/streams': () => ok({ data: [LIVE] }),
  '/channels/followers': () => ok({ total: 1234, data: [] }),
  '/subscriptions': () => ok({ total: 56, points: 60, data: [] }),
  '/bits/leaderboard': () => ok({ total: 2, data: [{ score: 100 }, { score: 250 }] })
};

// answer each helix path with DEFAULTS unless the test overrides it
const twitchReplies = (overrides = {}) => (url, config) => {
  const handler = { ...DEFAULTS, ...overrides }[url.replace(HELIX, '')];
  return handler ? handler(config) : fail(404);
};

const helixCalls = (path) => axios.get.mock.calls.filter(([url]) => url === `${HELIX}${path}`);

// a stored streamer with a token that's good for 4 more hours
const makeUser = (id, broadcasterType = 'affiliate') => userStore.upsert(id, {
  profile: { login: `s${id}`, displayName: `S${id}`, broadcasterType },
  tokens: { accessToken: `a${id}`, refreshToken: `r${id}`, expiresAt: Date.now() + 4 * 3600 * 1000, scopes: [] }
});

beforeEach(() => {
  jest.clearAllMocks();
  axios.post.mockReset();
  axios.get.mockImplementation(twitchReplies());
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('statsService.getStats', () => {
  test('combines followers, subs, bits and live status for an affiliate', async () => {
    const stats = await statsService.getStats(makeUser('1'));

    expect(stats).toMatchObject({
      followers: 1234,
      subscribers: 56,
      bitsTotal: 350,
      isLive: true,
      viewerCount: 42,
      startedAt: '2026-12-01T18:00:00Z',
      title: 'Any% practice',
      gameName: 'Celeste',
      unavailable: {}
    });
  });

  test('calls Helix as the streamer with the right ids', async () => {
    await statsService.getStats(makeUser('2'));

    const [, config] = helixCalls('/channels/followers')[0];
    expect(config.headers).toEqual({ 'Client-ID': 'test-client-id', Authorization: 'Bearer a2' });
    expect(config.params).toEqual({ broadcaster_id: '2', first: 1 });
    expect(helixCalls('/streams')[0][1].params).toEqual({ user_id: '2' });
    expect(helixCalls('/subscriptions')[0][1].params).toEqual({ broadcaster_id: '2', first: 1 });
    expect(helixCalls('/bits/leaderboard')[0][1].params).toEqual({ count: 100, period: 'all' });
  });

  test('offline channel: isLive false and no viewer count', async () => {
    axios.get.mockImplementation(twitchReplies({ '/streams': () => ok({ data: [] }) }));
    const stats = await statsService.getStats(makeUser('3'));
    expect(stats.isLive).toBe(false);
    expect(stats.viewerCount).toBeNull();
    expect(stats.startedAt).toBeNull();
  });

  test('regular streamer: subs and bits skipped without asking Twitch', async () => {
    const stats = await statsService.getStats(makeUser('4', ''));

    expect(stats.followers).toBe(1234);
    expect(stats.subscribers).toBeNull();
    expect(stats.bitsTotal).toBeNull();
    expect(stats.unavailable).toEqual({ subscribers: 'not_affiliate', bits: 'not_affiliate' });
    expect(helixCalls('/subscriptions')).toHaveLength(0);
    expect(helixCalls('/bits/leaderboard')).toHaveLength(0);
  });

  test('second dashboard refresh inside the cache window makes no new Twitch calls', async () => {
    const user = makeUser('5');
    await statsService.getStats(user);
    await statsService.getStats(user);
    expect(axios.get).toHaveBeenCalledTimes(4);
  });

  test('two tabs refreshing at once share the same Twitch calls', async () => {
    const user = makeUser('6');
    await Promise.all([statsService.getStats(user), statsService.getStats(user)]);
    expect(axios.get).toHaveBeenCalledTimes(4);
  });

  test('one number failing does not break the others, and it is retried next time', async () => {
    axios.get.mockImplementation(twitchReplies({ '/channels/followers': () => fail(503) }));
    const user = makeUser('7');

    const first = await statsService.getStats(user);
    expect(first.followers).toBeNull();
    expect(first.unavailable).toEqual({ followers: 'twitch_unavailable' });
    expect(first.subscribers).toBe(56);

    axios.get.mockImplementation(twitchReplies());
    const second = await statsService.getStats(user);
    expect(second.followers).toBe(1234);
    expect(second.unavailable).toEqual({});
  });

  test('revoked token: one refresh shared by every call, then retry works', async () => {
    axios.get.mockImplementation(twitchReplies({
      '/streams': (config) => (config.headers.Authorization === 'Bearer a8'
        ? fail(401, { message: 'Invalid OAuth token' })
        : ok({ data: [] })),
      '/channels/followers': (config) => (config.headers.Authorization === 'Bearer a8'
        ? fail(401, { message: 'Invalid OAuth token' })
        : ok({ total: 9 }))
    }));
    axios.post.mockResolvedValue({ data: { access_token: 'fresh8', refresh_token: 'r8b', expires_in: 14400, scope: [] } });

    const stats = await statsService.getStats(makeUser('8'));

    expect(stats.followers).toBe(9);
    expect(stats.unavailable).toEqual({});
    expect(axios.post.mock.calls.filter(([url]) => url === TOKEN_URL)).toHaveLength(1);
    expect(userStore.get('8').tokens.accessToken).toBe('fresh8');
  });

  test('missing scope: that number is marked, no refresh is attempted', async () => {
    axios.get.mockImplementation(twitchReplies({
      '/channels/followers': () => fail(401, { message: 'Missing scope: moderator:read:followers' })
    }));

    const stats = await statsService.getStats(makeUser('9'));

    expect(stats.unavailable).toEqual({ followers: 'missing_permission' });
    expect(stats.subscribers).toBe(56);
    expect(axios.post).not.toHaveBeenCalled();
  });

  test('refresh token rejected: whole request asks for a new login and tokens are wiped', async () => {
    axios.get.mockImplementation(() => fail(401, { message: 'Invalid OAuth token' }));
    axios.post.mockImplementation(() => fail(400, { message: 'Invalid refresh token' }));

    const err = await statsService.getStats(makeUser('10')).catch((e) => e);
    expect(err.code).toBe('REAUTH_REQUIRED');
    expect(userStore.get('10').tokens).toBeNull();
  });

  test('low rate-limit budget: subs and bits wait, live status and followers still load', async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 60);
    const lowBudget = (data) => () => ok(data, { 'ratelimit-remaining': '12', 'ratelimit-reset': reset });
    axios.get.mockImplementation(twitchReplies({
      '/streams': lowBudget({ data: [LIVE] }),
      '/channels/followers': lowBudget({ total: 1234 })
    }));
    const user = makeUser('11');
    await statsService.getStats(user); // first round reads the headers

    cache.clearPrefix('stats:11:');
    jest.clearAllMocks();
    const stats = await statsService.getStats(user);

    expect(stats.isLive).toBe(true);
    expect(stats.followers).toBe(1234);
    expect(stats.unavailable).toEqual({ subscribers: 'busy', bits: 'busy' });
    expect(helixCalls('/subscriptions')).toHaveLength(0);
  });

  test('forget() drops the cached numbers so the next request asks Twitch again', async () => {
    const user = makeUser('12');
    await statsService.getStats(user);
    statsService.forget('12');
    await statsService.getStats(user);
    expect(axios.get).toHaveBeenCalledTimes(8);
  });
});