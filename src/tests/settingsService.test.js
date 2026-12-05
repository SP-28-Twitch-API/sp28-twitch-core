// saved alert settings and stream style (SRS 3.3.4, 3.3.5, 3.3.6, 3.3.8)
const userStore = require('../store/userStore');
const settingsService = require('../services/settingsService');

const makeUser = (id) => userStore.upsert(id, { profile: { login: `s${id}`, displayName: `S${id}`, broadcasterType: '' } });

// run fn and hand back the error it throws
const errorFrom = (fn) => {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected an error');
};

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('settingsService', () => {
  test('a new streamer gets the defaults', () => {
    const settings = settingsService.current(makeUser('1'));
    expect(settings.style).toBe('pulse');
    expect(settings.alerts.follow).toEqual({ enabled: true, message: '{user} just followed!', durationSec: 5, sound: true });
    expect(Object.keys(settings.alerts)).toEqual(['follow', 'sub', 'resub', 'gift', 'cheer', 'redemption']);
  });

  test('save merges a partial change and keeps everything else', () => {
    makeUser('2');
    settingsService.save('2', { alerts: { follow: { message: '{user} joined the crew!', durationSec: 9 } } });
    const settings = settingsService.save('2', { style: 'cozy', alerts: { cheer: { sound: false } } });

    expect(settings.style).toBe('cozy');
    expect(settings.alerts.follow).toEqual({ enabled: true, message: '{user} joined the crew!', durationSec: 9, sound: true });
    expect(settings.alerts.cheer.sound).toBe(false);
    expect(settingsService.current(userStore.get('2'))).toEqual(settings); // stored, not just returned
  });

  test('alert text is trimmed and control characters are removed', () => {
    makeUser('3');
    const settings = settingsService.save('3', { alerts: { sub: { message: '  hi\n{user}\u0000!  ' } } });
    expect(settings.alerts.sub.message).toBe('hi {user} !');
  });

  test('bad values are refused with a message for each field, nothing is saved', () => {
    makeUser('4');
    const err = errorFrom(() => settingsService.save('4', {
      style: 'vaporwave',
      alerts: {
        follow: { message: '   ', durationSec: 60, enabled: 'yes' },
        raid: { enabled: true },
        cheer: { colour: 'red' }
      }
    }));

    expect(err.code).toBe('INVALID_INPUT');
    expect(err.status).toBe(400);
    expect(err.fields).toEqual({
      style: 'Pick one of the stream styles.',
      'alerts.follow.enabled': 'Must be on or off.',
      'alerts.follow.message': "Message can't be empty.",
      'alerts.follow.durationSec': 'Pick 2 to 15 seconds.',
      'alerts.raid': 'Unknown alert type.',
      'alerts.cheer.colour': 'Unknown setting.'
    });
    expect(settingsService.current(userStore.get('4')).style).toBe('pulse');
  });

  test('messages over 200 characters and non-integer durations are refused', () => {
    makeUser('5');
    const err = errorFrom(() => settingsService.save('5', { alerts: { gift: { message: 'x'.repeat(201), durationSec: 4.5 } } }));
    expect(err.fields).toEqual({
      'alerts.gift.message': 'Keep it under 200 characters.',
      'alerts.gift.durationSec': 'Pick 2 to 15 seconds.'
    });
  });

  test('a body that is not an object is refused', () => {
    makeUser('6');
    expect(errorFrom(() => settingsService.save('6', ['follow'])).code).toBe('INVALID_INPUT');
    expect(errorFrom(() => settingsService.save('6', { alerts: 'all' })).fields).toEqual({ alerts: 'Expected an object.' });
  });

  test('test alerts use a server-made sample event and always play', () => {
    const user = makeUser('7');
    settingsService.save('7', { alerts: { cheer: { enabled: false } } });

    const { event, settings } = settingsService.buildTestAlert(userStore.get('7'), { type: 'cheer' });

    expect(event).toMatchObject({ type: 'cheer', user: 'BitBandit', amount: 500, test: true });
    expect(event.id).toMatch(/^test-[a-f0-9]{12}$/);
    expect(settings.enabled).toBe(true);
    expect(user.broadcasterId).toBe('7');
  });

  test('test alerts can try unsaved edits from the alerts page', () => {
    const user = makeUser('8');
    const { settings } = settingsService.buildTestAlert(user, { type: 'follow', settings: { message: 'Welcome {user}', durationSec: 3 } });
    expect(settings).toEqual({ enabled: true, message: 'Welcome {user}', durationSec: 3, sound: true });
  });

  test('test alerts refuse unknown types and bad draft settings', () => {
    const user = makeUser('9');
    expect(errorFrom(() => settingsService.buildTestAlert(user, { type: 'raid' })).fields).toEqual({ type: 'Pick one of the alert types.' });
    expect(errorFrom(() => settingsService.buildTestAlert(user, { type: 'sub', settings: { durationSec: 99 } })).fields)
      .toEqual({ 'settings.durationSec': 'Pick 2 to 15 seconds.' });
  });
});