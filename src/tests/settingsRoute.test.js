// /api/settings and /api/alerts/test through the real Express app, Twitch calls mocked.
jest.mock('axios');

const request = require('supertest');
const axios = require('axios');
const app = require('../app');
const overlayHub = require('../services/overlayHub');

const loginAs = async (id) => {
  axios.post.mockResolvedValue({ data: { access_token: `a${id}`, refresh_token: `r${id}`, expires_in: 14400, scope: [] } });
  axios.get.mockResolvedValue({
    data: { data: [{ id, login: `s${id}`, display_name: `S${id}`, profile_image_url: 'https://img/p.png', broadcaster_type: '' }] }
  });
  const agent = request.agent(app);
  const start = await agent.get('/auth/login');
  const state = new URL(start.headers.location).searchParams.get('state');
  await agent.get(`/auth/callback?code=xyz&state=${state}`);
  return agent;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('GET/PUT /api/settings', () => {
  test('needs a login', async () => {
    expect((await request(app).get('/api/settings')).status).toBe(401);
    expect((await request(app).put('/api/settings').send({ style: 'cozy' })).status).toBe(401);
  });

  test('new streamer gets the defaults', async () => {
    const agent = await loginAs('400');
    const res = await agent.get('/api/settings');
    expect(res.status).toBe(200);
    expect(res.body.style).toBe('pulse');
    expect(res.body.alerts.sub.message).toBe('{user} subscribed at {tier}!');
    expect(res.body.saved).toBe(false); // nothing saved yet, frontend uploads its old copy
  });

  test('saves, returns the full settings and pushes them to open overlays', async () => {
    const agent = await loginAs('401');
    const push = jest.spyOn(overlayHub, 'send').mockReturnValue(1);

    const res = await agent.put('/api/settings').send({ style: 'terminal', alerts: { follow: { durationSec: 10 } } });

    expect(res.status).toBe(200);
    expect(res.body.overlays).toBe(1);
    expect(res.body.settings.style).toBe('terminal');
    expect(res.body.settings.alerts.follow.durationSec).toBe(10);
    expect(push).toHaveBeenCalledWith('401', { type: 'settings', settings: res.body.settings });
    const again = await agent.get('/api/settings');
    expect(again.body.alerts.follow.durationSec).toBe(10);
    expect(again.body.saved).toBe(true);
  });

  test('bad values answer 400 with the fields to fix', async () => {
    const agent = await loginAs('402');
    const res = await agent.put('/api/settings').send({ alerts: { follow: { durationSec: 0 } } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_INPUT');
    expect(res.body.fields).toEqual({ 'alerts.follow.durationSec': 'Pick 2 to 15 seconds.' });
  });

  test('broken JSON answers 400, not 500', async () => {
    const agent = await loginAs('403');
    const res = await agent.put('/api/settings').set('Content-Type', 'application/json').send('{"style":');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_INPUT');
  });
});

describe('POST /api/alerts/test', () => {
  test('sends a sample alert to the overlay and says how many got it', async () => {
    const agent = await loginAs('410');
    const push = jest.spyOn(overlayHub, 'send').mockReturnValue(1);

    const res = await agent.post('/api/alerts/test').send({ type: 'gift', settings: { durationSec: 4 } });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ delivered: 1 });
    const [id, message] = push.mock.calls[0];
    expect(id).toBe('410');
    expect(message.type).toBe('alert');
    expect(message.event).toMatchObject({ type: 'gift', user: 'GenerousGhost', amount: 5, test: true });
    expect(message.settings).toMatchObject({ enabled: true, durationSec: 4 });
  });

  test('no overlay open: delivered 0 so the page can say so', async () => {
    const agent = await loginAs('411');
    const res = await agent.post('/api/alerts/test').send({ type: 'follow' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ delivered: 0 });
  });

  test('unknown alert type answers 400', async () => {
    const agent = await loginAs('412');
    const res = await agent.post('/api/alerts/test').send({ type: 'raid' });
    expect(res.status).toBe(400);
    expect(res.body.fields).toEqual({ type: 'Pick one of the alert types.' });
  });
});