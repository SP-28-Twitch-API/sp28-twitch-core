const axios = require('axios');
const twitchConfig = require('../config/twitch');
const tokenManager = require('./tokenManager');
const { HELIX_URL } = require('./twitchApi');
const { AppError } = require('../utils/errors');

// twitch gives every app + streamer pair 800 points a minute, most calls cost 1 (sdd 5.4)
// under this many left we skip the calls that can wait and keep the important ones
const LOW_BUDGET = 50;
const TIMEOUT_MS = 8000;

// broadcasterId -> { remaining, resetAt } from twitch's ratelimit headers
const budgets = new Map();

function trackBudget(broadcasterId, headers) {
  if (!headers) return;
  const remaining = Number(headers['ratelimit-remaining']);
  const reset = Number(headers['ratelimit-reset']); // unix seconds
  if (!Number.isFinite(remaining)) return;
  budgets.set(String(broadcasterId), {
    remaining,
    resetAt: Number.isFinite(reset) ? reset * 1000 : Date.now() + 60 * 1000
  });
}

function budgetFor(broadcasterId) {
  const budget = budgets.get(String(broadcasterId));
  if (!budget) return null;
  if (Date.now() >= budget.resetAt) {
    budgets.delete(String(broadcasterId)); // bucket refilled
    return null;
  }
  return budget;
}

// missing scope looks like a 401 too, but a refresh won't fix that one
const isMissingScope = (err) => {
  const data = err.response && err.response.data;
  return /scope/i.test((data && data.message) || '');
};

const tagged = (err, reason) => {
  err.reason = reason;
  return err;
};

// req: { method, url, params, data }
async function send(broadcasterId, req, accessToken) {
  const config = {
    params: req.params,
    timeout: TIMEOUT_MS,
    headers: {
      'Client-ID': twitchConfig.clientId,
      Authorization: `Bearer ${accessToken}`
    }
  };
  const res = req.method === 'POST' ? await axios.post(req.url, req.data, config) : await axios.get(req.url, config);
  trackBudget(broadcasterId, res.headers);
  return res.data;
}

// call helix as this streamer, essential: false --> skipped while the rate limit budget is low
async function call(broadcasterId, req, { essential = true } = {}) {
  const id = String(broadcasterId);
  const budget = budgetFor(id);
  if (!essential && budget && budget.remaining < LOW_BUDGET) {
    throw tagged(new AppError('TWITCH_UNAVAILABLE', `skipped ${req.url}, only ${budget.remaining} points left`), 'busy');
  }

  try {
    return await send(id, req, await tokenManager.getValidAccessToken(id));
  } catch (err) {
    if (err instanceof AppError) throw err; // REAUTH_REQUIRED or TWITCH_UNAVAILABLE from the refresh
    const status = err.response && err.response.status;
    trackBudget(id, err.response && err.response.headers);

    if (status === 401 && !isMissingScope(err)) {
      // token died before its expiry time (revoked, password change), one forced refresh then retry (sdd 5.1)
      try {
        return await send(id, req, await tokenManager.refreshAccessToken(id));
      } catch (retryErr) {
        if (retryErr instanceof AppError) throw retryErr;
        throw tagged(retryErr, 'missing_permission');
      }
    }
    if (status === 401 || status === 403) throw tagged(err, 'missing_permission');
    throw tagged(err, 'twitch_unavailable'); // 429, 5xx, timeout, network
  }
}

// GET a helix endpoint, path like '/streams'
const get = (broadcasterId, path, params = {}, options) =>
  call(broadcasterId, { method: 'GET', url: `${HELIX_URL}${path}`, params }, options);

// POST json to a full url (eventsub subscriptions can point at the twitch cli mock in dev)
const post = (broadcasterId, url, data, options) => call(broadcasterId, { method: 'POST', url, data }, options);

module.exports = { get, post, budgetFor, LOW_BUDGET, _budgets: budgets };