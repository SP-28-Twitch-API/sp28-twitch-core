// GET /api/stats through the real Express app (SRS 3.2.2, 3.2.3), Twitch calls mocked.
jest.mock('axios');

const request = require('supertest');
const axios = require('axios');
const app = require('../app');
const userStore = require('../store/userStore');

const HELIX = 'https://api.twitch.tv/helix';

const helixReply = (url) => {
  const path = url.replace(HELIX, '');
  if (path === '/users') {
    return { data: { data: [{ id: '300', login: 's300', display_name: 'S300', profile_image_url: 'https://img/p.png', broadcaster_type: 'affiliate' }] } };
  }
  if (path === '/streams') return { data: { data: [] } };
  if (path === '/channels/followers') return { data: { total: 77, data: [] } };
  if (path === '/subscriptions') return { data: { total: 5, data: [] } };
  if (path === '/bits/leaderboard') return { data: { data: [{ score: 40 }] } };
  return null;
};

const loginAs = async (id) => {
  axios.post.mockResolvedValue({ data: { access_token: `a${id}`, refresh_token: `r${id}`, expires_in: 14400, scope: [] } });
  axios.get.mockImplementation(async (url) => helixReply(url) || Promise.reject({ response: { status: 404, data: {} } }));
  const agent = request.agent(app);
  const start = await agent.get('/auth/login');
  const state = new URL(start.headers.location).searchParams.get('state');
  await agent.get(`/auth/callback?code=xyz&state=${state}`);
  axios.post.mockReset();
  return agent;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('GET /api/stats', () => {
  test('needs a login', async () => {
    const res = await request(app).get('/api/stats');
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('SESSION_EXPIRED');
  });

  test('returns the dashboard numbers as JSON and never tokens', async () => {
    const agent = await loginAs('300');

    const res = await agent.get('/api/stats');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      followers: 77,
      subscribers: 5,
      bitsTotal: 40,
      isLive: false,
      viewerCount: null,
      unavailable: {}
    });
    expect(JSON.stringify(res.body)).not.toContain('a300');
  });

  test('dead refresh token answers 401 so the dashboard sends them to log in', async () => {
    const agent = await loginAs('300');
    axios.get.mockRejectedValue({ response: { status: 401, data: { message: 'Invalid OAuth token' }, headers: {} } });
    axios.post.mockRejectedValue({ response: { status: 400, data: { message: 'Invalid refresh token' } } });

    // the earlier test cached this channel's numbers, start clean
    require('../services/statsService').forget('300');
    const res = await agent.get('/api/stats');

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('REAUTH_REQUIRED');
    expect(userStore.get('300').tokens).toBeNull();
  });
});