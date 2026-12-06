// /api/events/status and /api/events/recent through the real Express app.
jest.mock('axios');

const request = require('supertest');
const axios = require('axios');
const app = require('../app');
const channelEvents = require('../services/channelEvents');
const overlayHub = require('../services/overlayHub');

const loginAs = async (id) => {
  axios.post.mockResolvedValue({ data: { access_token: `a${id}`, refresh_token: `r${id}`, expires_in: 14400, scope: [] } });
  axios.get.mockResolvedValue({
    data: { data: [{ id, login: `s${id}`, display_name: `S${id}`, profile_image_url: 'https://img/p.png', broadcaster_type: 'affiliate' }] }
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

describe('/api/events', () => {
  test('need a login', async () => {
    expect((await request(app).get('/api/events/status')).status).toBe(401);
    expect((await request(app).get('/api/events/recent')).status).toBe(401);
  });

  test('status says eventsub is off in tests and counts open overlays', async () => {
    const agent = await loginAs('500');
    jest.spyOn(overlayHub, 'count').mockReturnValue(2);

    const res = await agent.get('/api/events/status');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: 'disabled', subscriptions: {}, overlays: 2 });
  });

  test('recent lists this channel\'s live events, newest first', async () => {
    const agent = await loginAs('501');
    jest.spyOn(overlayHub, 'send').mockReturnValue(0);
    channelEvents.publish('501', 'channel.follow', { user_name: 'First' }, 'e1');
    channelEvents.publish('501', 'channel.cheer', { user_name: 'Second', bits: 50, message: '' }, 'e2');
    channelEvents.publish('999', 'channel.follow', { user_name: 'OtherChannel' }, 'e3');

    const res = await agent.get('/api/events/recent');

    expect(res.status).toBe(200);
    expect(res.body.events.map((e) => e.user)).toEqual(['Second', 'First']);
  });

  test('replay of an event that is not in the recent list answers 400', async () => {
    const agent = await loginAs('502');
    const res = await agent.post('/api/events/replay').send({ id: 'missing' });
    expect(res.status).toBe(400);
    expect(res.body.fields).toEqual({ id: 'That event is no longer in the recent list.' });
  });  
});