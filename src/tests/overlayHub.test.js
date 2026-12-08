// OBS overlay websocket (SRS 3.3.3, 3.3.8, 3.5.2), real ws server on a random port.
const http = require('http');
const WebSocket = require('ws');
const userStore = require('../store/userStore');
const overlayHub = require('../services/overlayHub');
const settingsService = require('../services/settingsService');

let server;
let port;

const makeUser = (id) => userStore.upsert(id, { profile: { login: `s${id}`, displayName: `S${id}`, broadcasterType: '' } });

// connect like the overlay page does, collect every message it gets
const connect = (token) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/overlay?token=${token}`);
  ws.messages = [];
  ws.on('message', (data) => ws.messages.push(JSON.parse(data)));
  ws.once('open', () => resolve(ws));
  ws.once('unexpected-response', (req, res) => reject(Object.assign(new Error('refused'), { status: res.statusCode })));
  ws.once('error', reject);
});

const nextMessage = (ws, count = 1) => new Promise((resolve) => {
  const check = () => (ws.messages.length >= count ? resolve(ws.messages[count - 1]) : setTimeout(check, 5));
  check();
});

const closed = (ws) => new Promise((resolve) => ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })));

beforeAll(async () => {
  server = http.createServer((req, res) => res.end());
  server.on('upgrade', (req, socket, head) => {
    if (!overlayHub.handleUpgrade(req, socket, head)) socket.destroy();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

afterAll(async () => {
  overlayHub.close();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

describe('overlayHub', () => {
  test('a valid overlay token connects and gets the saved settings first', async () => {
    const user = makeUser('1');
    settingsService.save('1', { style: 'arcade' });

    const ws = await connect(user.overlayToken);
    const hello = await nextMessage(ws);

    expect(hello.type).toBe('hello');
    expect(hello.settings.style).toBe('arcade');
    expect(hello.settings.alerts.follow.enabled).toBe(true);
    ws.close();
  });

  test('a wrong token is refused before the websocket opens', async () => {
    const err = await connect('0'.repeat(32)).catch((e) => e);
    expect(err.status).toBe(401);
    const bad = await connect('not-a-token').catch((e) => e);
    expect(bad.status).toBe(401);
  });

  test('send() reaches every overlay of that streamer only', async () => {
    const a = makeUser('2');
    const b = makeUser('3');
    const obs = await connect(a.overlayToken);
    const preview = await connect(a.overlayToken);
    const other = await connect(b.overlayToken);
    await Promise.all([nextMessage(obs), nextMessage(preview), nextMessage(other)]);

    const delivered = overlayHub.send('2', { type: 'alert', event: { id: 'e1', type: 'follow', user: 'Kavi' } });

    expect(delivered).toBe(2);
    expect((await nextMessage(obs, 2)).event.user).toBe('Kavi');
    expect((await nextMessage(preview, 2)).event.id).toBe('e1');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(other.messages).toHaveLength(1); // only its hello
    [obs, preview, other].forEach((ws) => ws.close());
  });

  test('regenerating the overlay url closes old overlays with code 4001', async () => {
    const user = makeUser('4');
    const ws = await connect(user.overlayToken);
    await nextMessage(ws);
    const oldToken = user.overlayToken;

    userStore.regenerateOverlayToken('4');
    overlayHub.closeFor('4');
    const { code } = await closed(ws);

    expect(code).toBe(overlayHub.CLOSE_TOKEN_GONE);
    expect((await connect(oldToken).catch((e) => e)).status).toBe(401);
  });

  test('more than 5 overlays for one channel are refused', async () => {
    const user = makeUser('5');
    const open = [];
    for (let i = 0; i < 5; i += 1) open.push(await connect(user.overlayToken));

    const err = await connect(user.overlayToken).catch((e) => e);
    expect(err.status).toBe(429);
    expect(overlayHub.count('5')).toBe(5);
    open.forEach((ws) => ws.close());
  });

  test('closed overlays are forgotten', async () => {
    const user = makeUser('6');
    const ws = await connect(user.overlayToken);
    ws.close();
    await closed(ws);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(overlayHub.count('6')).toBe(0);
    expect(overlayHub.send('6', { type: 'alert' })).toBe(0);
  });
});