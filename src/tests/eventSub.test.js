// EventSub WebSocket client (SRS 3.3.1, 3.5.5, SDD 5.2) against a fake Twitch EventSub server.
jest.mock('axios');

const axios = require('axios');
const { WebSocketServer } = require('ws');
const userStore = require('../store/userStore');
const overlayHub = require('../services/overlayHub');
const channelEvents = require('../services/channelEvents');
const { EventSubManager, SUBSCRIPTIONS } = require('../services/eventSub');

const SUBS_URL = 'http://127.0.0.1:9/eventsub/subscriptions'; // axios is mocked, nothing listens here
let wss;
let port;
let sockets; // every socket the fake twitch server accepted, in order
let sessionCount;
let manager;

// the fake twitch server: every connection gets a welcome with a new session id
const welcome = (sessionId, keepalive = 10) => ({
  metadata: { message_id: `w-${sessionId}`, message_type: 'session_welcome', message_timestamp: new Date().toISOString() },
  payload: { session: { id: sessionId, status: 'connected', keepalive_timeout_seconds: keepalive, reconnect_url: null } }
});
const notification = (messageId, type, event, timestamp = new Date().toISOString()) => ({
  metadata: { message_id: messageId, message_type: 'notification', message_timestamp: timestamp, subscription_type: type, subscription_version: '1' },
  payload: { subscription: { type }, event }
});
const send = (ws, message) => ws.send(JSON.stringify(message));

const waitFor = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting');
};

const subscriptionPosts = () => axios.post.mock.calls.filter(([url]) => url === SUBS_URL);

const makeUser = (id, broadcasterType = 'affiliate') => userStore.upsert(id, {
  profile: { login: `s${id}`, displayName: `S${id}`, broadcasterType },
  tokens: { accessToken: `a${id}`, refreshToken: `r${id}`, expiresAt: Date.now() + 4 * 3600 * 1000, scopes: [] }
});

let keepaliveForNext = 10;

beforeAll(async () => {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  wss.on('connection', (ws, req) => {
    sessionCount += 1;
    ws.path = req.url;
    sockets.push(ws);
    send(ws, welcome(`session-${sessionCount}`, keepaliveForNext));
  });
  await new Promise((resolve) => wss.once('listening', resolve));
  port = wss.address().port;
});
afterAll(() => new Promise((resolve) => wss.close(resolve)));

beforeEach(() => {
  sockets = [];
  sessionCount = 0;
  keepaliveForNext = 10;
  jest.clearAllMocks();
  axios.post.mockReset();
  axios.post.mockResolvedValue({ data: { data: [{ status: 'enabled' }] }, headers: {} });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  manager = new EventSubManager({
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    subscriptionsUrl: SUBS_URL,
    backoffMs: 20,
    keepaliveGraceMs: 0,
    log: false
  });
});
afterEach(() => {
  manager.stopAll();
  for (const ws of wss.clients) ws.terminate();
  jest.restoreAllMocks();
});

describe('EventSub connection', () => {
  test('after the welcome it creates every subscription on that session', async () => {
    makeUser('1');
    manager.start('1');
    await waitFor(() => subscriptionPosts().length === SUBSCRIPTIONS.length);

    const bodies = subscriptionPosts().map(([, body]) => body);
    const follow = bodies.find((b) => b.type === 'channel.follow');
    expect(follow).toEqual({
      type: 'channel.follow',
      version: '2',
      condition: { broadcaster_user_id: '1', moderator_user_id: '1' },
      transport: { method: 'websocket', session_id: 'session-1' }
    });
    const [, , config] = subscriptionPosts()[0];
    expect(config.headers).toEqual({ 'Client-ID': 'test-client-id', Authorization: 'Bearer a1' });

    await waitFor(() => manager.status('1').subscriptions.redemption === 'enabled');
    expect(manager.status('1').state).toBe('connected');
  });

  test('regular streamer: subs, cheers and redemptions are skipped, follows and live status still on', async () => {
    makeUser('2', '');
    manager.start('2');
    await waitFor(() => Object.keys(manager.status('2').subscriptions).length === SUBSCRIPTIONS.length);

    expect(subscriptionPosts().map(([, b]) => b.type).sort()).toEqual(['channel.chat.message', 'channel.follow', 'stream.offline', 'stream.online']);
    expect(manager.status('2').subscriptions).toMatchObject({ follow: 'enabled', sub: 'not_affiliate', cheer: 'not_affiliate' });
  });

  test('a notification becomes an alert on the overlay, a repeat of the same message is ignored', async () => {
    makeUser('3');
    const push = jest.spyOn(overlayHub, 'send').mockReturnValue(1);
    manager.start('3');
    await waitFor(() => manager.status('3').state === 'connected');

    const follow = notification('msg-1', 'channel.follow', { user_id: '99', user_login: 'kavi', user_name: 'Kavi', broadcaster_user_id: '3' });
    send(sockets[0], follow);
    send(sockets[0], follow); // twitch may send the same message twice
    await waitFor(() => push.mock.calls.length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(push).toHaveBeenCalledTimes(1);
    const [id, message] = push.mock.calls[0];
    expect(id).toBe('3');
    expect(message.type).toBe('alert');
    expect(message.event).toMatchObject({ id: 'msg-1', type: 'follow', user: 'Kavi' });
    expect(message.settings.enabled).toBe(true);
    expect(channelEvents.recent('3')[0].user).toBe('Kavi');
    expect(manager.status('3').lastEventAt).not.toBeNull();
  });

  test('notifications older than 10 minutes are ignored', async () => {
    makeUser('4');
    const push = jest.spyOn(overlayHub, 'send').mockReturnValue(1);
    manager.start('4');
    await waitFor(() => manager.status('4').state === 'connected');

    const old = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    send(sockets[0], notification('old-1', 'channel.follow', { user_name: 'Late' }, old));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(push).not.toHaveBeenCalled();
  });

  test('session_reconnect: moves to the new url, keeps subscriptions, closes the old socket', async () => {
    makeUser('5');
    manager.start('5');
    await waitFor(() => subscriptionPosts().length === SUBSCRIPTIONS.length);
    const oldSocket = sockets[0];
    const oldClosed = new Promise((resolve) => oldSocket.once('close', resolve));

    send(oldSocket, {
      metadata: { message_id: 'r-1', message_type: 'session_reconnect', message_timestamp: new Date().toISOString() },
      payload: { session: { id: 'session-1', status: 'reconnecting', reconnect_url: `ws://127.0.0.1:${port}/reconnect` } }
    });

    await oldClosed;
    expect(sockets[1].path).toBe('/reconnect');
    expect(subscriptionPosts()).toHaveLength(SUBSCRIPTIONS.length); // nothing re-created
    expect(manager.status('5').state).toBe('connected');

    const push = jest.spyOn(overlayHub, 'send').mockReturnValue(1);
    send(sockets[1], notification('after-move', 'channel.cheer', { user_name: 'Jonah', bits: 100, message: 'Cheer100 nice' }));
    await waitFor(() => push.mock.calls.length === 1);
    expect(push.mock.calls[0][1].event).toMatchObject({ type: 'cheer', user: 'Jonah', amount: 100 });
  });

  test('unexpected close: reconnects and subscribes again on the new session', async () => {
    makeUser('6');
    manager.start('6');
    await waitFor(() => subscriptionPosts().length === SUBSCRIPTIONS.length);

    sockets[0].terminate(); // twitch dropped us
    await waitFor(() => subscriptionPosts().length === SUBSCRIPTIONS.length * 2);

    expect(subscriptionPosts()[SUBSCRIPTIONS.length][1].transport.session_id).toBe('session-2');
    await waitFor(() => manager.status('6').state === 'connected');
  });

  test('no keepalive in time: treats the line as dead and reconnects', async () => {
    makeUser('7');
    keepaliveForNext = 1; // the fake server promises a message every second, then sends nothing
    manager.start('7');
    await waitFor(() => sockets.length === 1);
    keepaliveForNext = 10;

    await waitFor(() => sockets.length === 2, 3000);
    await waitFor(() => manager.status('7').state === 'connected');
  });

  test('streamer removed the app on twitch: tokens are cleared and listening stops', async () => {
    makeUser('8');
    manager.start('8');
    await waitFor(() => manager.status('8').state === 'connected');

    send(sockets[0], {
      metadata: { message_id: 'rv-1', message_type: 'revocation', message_timestamp: new Date().toISOString() },
      payload: { subscription: { type: 'channel.follow', status: 'authorization_revoked' } }
    });

    await waitFor(() => manager.status('8').state === 'needs_login');
    expect(userStore.get('8').tokens).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sockets).toHaveLength(1); // no reconnect loop
  });

  test('dead login while subscribing: stops instead of retrying forever', async () => {
    makeUser('9');
    userStore.clearTokens('9'); // like a refresh token twitch no longer accepts
    manager.start('9');

    await waitFor(() => manager.status('9').state === 'needs_login');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sockets).toHaveLength(1);
    expect(subscriptionPosts()).toHaveLength(0);
  });

  test('a subscription Twitch refuses is marked, the rest still work', async () => {
    makeUser('10');
    axios.post.mockImplementation((url, body) => (body.type === 'channel.cheer'
      ? Promise.reject(Object.assign(new Error('403'), { response: { status: 403, data: { message: 'subscription missing proper authorization' }, headers: {} } }))
      : Promise.resolve({ data: {}, headers: {} })));
    manager.start('10');

    await waitFor(() => Object.keys(manager.status('10').subscriptions).length === SUBSCRIPTIONS.length);
    expect(manager.status('10').subscriptions).toMatchObject({ cheer: 'missing_permission', follow: 'enabled', sub: 'enabled' });
    expect(manager.status('10').state).toBe('connected');
  });

  test('stop() closes the connection and it stays closed', async () => {
    makeUser('11');
    manager.start('11');
    await waitFor(() => manager.status('11').state === 'connected');
    const closed = new Promise((resolve) => sockets[0].once('close', resolve));

    manager.stop('11');
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sockets).toHaveLength(1);
    expect(manager.status('11').state).toBe('stopped');
  });


  test('chat is read as the streamer themselves', async () => {
    makeUser('13');
    manager.start('13');
    await waitFor(() => subscriptionPosts().length === SUBSCRIPTIONS.length);
    const chat = subscriptionPosts().map(([, b]) => b).find((b) => b.type === 'channel.chat.message');
    expect(chat.condition).toEqual({ broadcaster_user_id: '13', user_id: '13' });
  });

  test('state changes are pushed to open dashboards, a dropped connection is marked as a gap', async () => {
    makeUser('14');
    const states = [];
    const unsubscribe = channelEvents.subscribe('14', (kind, data) => { if (kind === 'status') states.push(data); });
    manager.start('14');
    await waitFor(() => states.some((s) => s.state === 'connected'));
    expect(states[0].state).toBe('connecting');
    expect(manager.status('14').lastGapAt).toBeNull();

    sockets[0].terminate();
    await waitFor(() => states.some((s) => s.state === 'reconnecting'));
    await waitFor(() => manager.status('14').lastGapAt !== null);
    expect(manager.status('14').state).toBe('connected');
    unsubscribe();
  });

  test('start() twice keeps one connection, and nothing starts when turned off', async () => {
    makeUser('12');
    manager.start('12');
    manager.start('12');
    await waitFor(() => manager.status('12').state === 'connected');
    expect(sockets).toHaveLength(1);

    manager.stopAll();
    const disabled = new EventSubManager({ enabled: false });
    expect(disabled.start('12')).toBeNull();
    expect(disabled.status('12').state).toBe('disabled');
  });
});