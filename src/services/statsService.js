const helix = require('./helixClient');
const cache = require('./cacheManager');

// how long each number is reused before asking twitch again (sdd 5.3)
const TTL = {
  stream: 30 * 1000, // live status + viewers change fast
  followers: 60 * 1000,
  subscribers: 60 * 1000,
  bits: 5 * 60 * 1000 // all-time leaderboard barely moves, and it's the call we can skip
};

const keyFor = (id, name) => `stats:${id}:${name}`;

// GET /streams: empty list means offline (srs 3.2.2)
async function fetchStream(id) {
  const body = await helix.get(id, '/streams', { user_id: id });
  const stream = body.data && body.data[0];
  if (!stream) return { isLive: false, viewerCount: null, startedAt: null, title: null, gameName: null };
  return {
    isLive: true,
    viewerCount: stream.viewer_count,
    startedAt: stream.started_at,
    title: stream.title,
    gameName: stream.game_name
  };
}

// GET /channels/followers: first=1 because we only need the total (srs 3.2.3)
async function fetchFollowers(id) {
  const body = await helix.get(id, '/channels/followers', { broadcaster_id: id, first: 1 });
  return body.total;
}

// GET /subscriptions: affiliate/partner only (srs 3.2.3)
async function fetchSubscribers(id) {
  const body = await helix.get(id, '/subscriptions', { broadcaster_id: id, first: 1 }, { essential: false });
  return body.total;
}

// GET /bits/leaderboard: twitch has no "total bits" number, so we add up the top 100 all-time cheerers
async function fetchBits(id) {
  const body = await helix.get(id, '/bits/leaderboard', { count: 100, period: 'all' }, { essential: false });
  return (body.data || []).reduce((sum, row) => sum + (Number(row.score) || 0), 0);
}

const isMonetized = (user) => Boolean(user.profile && user.profile.broadcasterType);

// one dashboard stats object, a failing number never breaks the others
async function getStats(user) {
  const id = String(user.broadcasterId);
  const monetized = isMonetized(user);
  const notAffiliate = () => Promise.reject(Object.assign(new Error('not affiliate'), { reason: 'not_affiliate' }));

  const [stream, followers, subscribers, bits] = await Promise.allSettled([
    cache.getOrFetch(keyFor(id, 'stream'), TTL.stream, () => fetchStream(id)),
    cache.getOrFetch(keyFor(id, 'followers'), TTL.followers, () => fetchFollowers(id)),
    monetized ? cache.getOrFetch(keyFor(id, 'subscribers'), TTL.subscribers, () => fetchSubscribers(id)) : notAffiliate(),
    monetized ? cache.getOrFetch(keyFor(id, 'bits'), TTL.bits, () => fetchBits(id)) : notAffiliate()
  ]);

  // a dead login is the one failure the whole request should report, the dashboard sends them to log in
  const reauth = [stream, followers, subscribers, bits]
    .find((r) => r.status === 'rejected' && r.reason && r.reason.code === 'REAUTH_REQUIRED');
  if (reauth) throw reauth.reason;

  const unavailable = {};
  const valueOf = (name, result) => {
    if (result.status === 'fulfilled') return result.value;
    unavailable[name] = (result.reason && result.reason.reason) || 'twitch_unavailable';
    if (unavailable[name] !== 'not_affiliate') {
      const err = result.reason || {};
      console.error(`[Stats] ${name} unavailable for ${id}: ${unavailable[name]}`, (err.response && err.response.data) || err.detail || err.message || '');
    }
    return null;
  };

  const live = valueOf('stream', stream) || { isLive: false, viewerCount: null, startedAt: null, title: null, gameName: null };

  return {
    followers: valueOf('followers', followers),
    subscribers: valueOf('subscribers', subscribers),
    bitsTotal: valueOf('bits', bits),
    ...live,
    unavailable,
    updatedAt: new Date().toISOString()
  };
}

// called on disconnect and delete so nothing about the channel stays in memory
function forget(broadcasterId) {
  cache.clearPrefix(`stats:${broadcasterId}:`);
  helix._budgets.delete(String(broadcasterId));
}

// a live event changed a number (new follower, went live), so the next dashboard refresh asks twitch again
function invalidate(broadcasterId, name) {
  cache.delete(keyFor(String(broadcasterId), name));
}

module.exports = { getStats, forget, invalidate, TTL };