// GET /api/events/stream (server-sent events) and POST /api/events/replay, controller level (SRS 3.2.4, 3.2.5, 3.4.1)
const { EventEmitter } = require('events');
const userStore = require('../store/userStore');
const sessionStore = require('../services/sessionStore');
const overlayHub = require('../services/overlayHub');
const channelEvents = require('../services/channelEvents');
const events = require('../controllers/eventsController');

// a stand-in for express's res that records what was streamed
const fakeRes = () => {
  const res = new EventEmitter();
  res.chunks = [];
  res.ended = false;
  res.status = (code) => { res.statusCode = code; return res; };
  res.set = (headers) => { res.headers = headers; return res; };
  res.flushHeaders = () => {};
  res.write = (chunk) => { res.chunks.push(chunk); return true; };
  res.end = () => { res.ended = true; };
  res.json = (body) => { res.body = body; return res; };
  return res;
};

// parse "event: x\ndata: {...}\n\n" chunks into [{ kind, data }]
const messages = (res) => res.chunks
  .filter((c) => c.startsWith('event: '))
  .map((c) => {
    const [kindLine, dataLine] = c.trim().split('\n');
    return { kind: kindLine.slice(7), data: JSON.parse(dataLine.slice(6)) };
  });

const login = (id) => {
  const user = userStore.upsert(id, {
    profile: { login: `s${id}`, displayName: `S${id}`, broadcasterType: 'affiliate' },
    tokens: { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600 * 1000, scopes: [] }
  });
  return { user, sessionId: sessionStore.create(id) };
};

const openStream = (id) => {
  const { user, sessionId } = login(id);
  const res = fakeRes();
  events.stream({ user, sessionId }, res);
  return res;
};

beforeEach(() => {
  jest.spyOn(overlayHub, 'send').mockReturnValue(1);
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('live dashboard stream', () => {
  test('opens as an event stream and starts with status, recent events and chat', () => {
    login('1');
    channelEvents.publish('1', 'channel.follow', { user_name: 'Before' }, 'b1');
    channelEvents.publish('1', 'channel.chat.message', { chatter_user_name: 'Chatty', message: { text: 'hello' } }, 'b2');

    const res = openStream('1');

    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('text/event-stream; charset=utf-8');
    const [hello] = messages(res);
    expect(hello.kind).toBe('hello');
    expect(hello.data.status.state).toBe('disabled'); // eventsub is off in tests
    expect(hello.data.events[0].user).toBe('Before');
    expect(hello.data.chat[0].text).toBe('hello');
    res.emit('close');
  });

  test('new events, chat and status arrive as they happen, only for this channel', () => {
    const res = openStream('2');
    channelEvents.publish('2', 'channel.cheer', { user_name: 'Fan', bits: 100, message: '' }, 'e1');
    channelEvents.publish('2', 'channel.chat.message', { chatter_user_name: 'Viewer', message: { text: 'pog' } }, 'c1');
    channelEvents.notify('2', 'status', { state: 'reconnecting' });
    channelEvents.publish('3', 'channel.follow', { user_name: 'OtherChannel' }, 'x1');

    const kinds = messages(res).map((m) => m.kind);
    expect(kinds).toEqual(['hello', 'event', 'chat', 'status']);
    expect(messages(res)[1].data).toMatchObject({ type: 'cheer', user: 'Fan', amount: 100 });
    expect(messages(res)[3].data).toMatchObject({ state: 'reconnecting', overlays: 0 });
    res.emit('close');
  });

  test('closing the tab unsubscribes, nothing more is written', () => {
    const res = openStream('4');
    res.emit('close');
    const before = res.chunks.length;
    channelEvents.publish('4', 'channel.follow', { user_name: 'Late' }, 'e2');
    expect(res.chunks.length).toBe(before);
    expect(res.ended).toBe(true);
  });

  test('disconnect or delete ends every open feed for that channel', () => {
    const res = openStream('5');
    channelEvents.forget('5', 'deleted');
    expect(messages(res).pop()).toEqual({ kind: 'ended', data: { reason: 'deleted' } });
    expect(res.ended).toBe(true);
  });

  test('at most 5 feeds per streamer', () => {
    const open = [1, 2, 3, 4, 5].map(() => openStream('6'));
    expect(() => openStream('6')).toThrow();
    open[0].emit('close');
    const again = openStream('6'); // a slot is free again
    expect(messages(again)[0].kind).toBe('hello');
    [...open, again].forEach((res) => res.emit('close'));
  });

  test('replay plays a recent real event on the overlay again with a new id', () => {
    const { user } = login('7');
    const event = channelEvents.publish('7', 'channel.follow', { user_name: 'Replayed' }, 'r1');
    overlayHub.send.mockClear();

    const res = fakeRes();
    events.replay({ user, body: { id: 'r1' } }, res);

    expect(res.body).toEqual({ delivered: 1 });
    const [, message] = overlayHub.send.mock.calls[0];
    expect(message.event.user).toBe(event.user);
    expect(message.event.id).toMatch(/^r1-replay-\d+$/);
    expect(message.settings.enabled).toBe(true);
  });

  test('replay of an unknown event is refused', () => {
    const { user } = login('8');
    expect(() => events.replay({ user, body: { id: 'nope' } }, fakeRes())).toThrow();
  });
});