const crypto = require('crypto');
const userStore = require('../store/userStore');
const { AppError } = require('../utils/errors');

// same alert types and defaults as frontend/src/lib/alertSettings.js (srs 3.3.4, 3.3.5)
const ALERT_TYPES = ['follow', 'sub', 'resub', 'gift', 'cheer', 'redemption'];
const STYLES = ['pulse', 'arcade', 'cozy', 'terminal', 'studio'];
const DEFAULT_STYLE = 'pulse';
const LIMITS = { messageMax: 200, durationMin: 2, durationMax: 15 };

const DEFAULT_ALERTS = {
  follow: { enabled: true, message: '{user} just followed!', durationSec: 5, sound: true },
  sub: { enabled: true, message: '{user} subscribed at {tier}!', durationSec: 7, sound: true },
  resub: { enabled: true, message: '{user} resubscribed for {months} months!', durationSec: 7, sound: true },
  gift: { enabled: true, message: '{user} gifted {amount} subs!', durationSec: 8, sound: true },
  cheer: { enabled: true, message: '{user} cheered {amount} Bits!', durationSec: 6, sound: true },
  redemption: { enabled: true, message: '{user} redeemed {reward}', durationSec: 5, sound: false }
};

// made-up events for "send test", built here so a test can never carry anything the browser invented
const SAMPLE_EVENTS = {
  follow: { type: 'follow', user: 'PixelPanda' },
  sub: { type: 'sub', user: 'NightOwlGG', tier: 1 },
  resub: { type: 'resub', user: 'CaffeineQueen', tier: 1, months: 14, message: 'Still here, still vibing!' },
  gift: { type: 'gift', user: 'GenerousGhost', amount: 5, tier: 1 },
  cheer: { type: 'cheer', user: 'BitBandit', amount: 500, message: 'GG that clutch was insane' },
  redemption: { type: 'redemption', user: 'HydroHomie', reward: 'Hydrate!', message: 'drink water chat' }
};

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// no invisible control characters in alert text (tabs, newlines, null bytes)
const cleanText = (text) => text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

// the streamer's saved settings with defaults filled in for anything missing
function current(user) {
  const saved = (user && user.settings) || {};
  const savedAlerts = isPlainObject(saved.alerts) ? saved.alerts : {};
  const alerts = {};
  for (const type of ALERT_TYPES) alerts[type] = { ...DEFAULT_ALERTS[type], ...(savedAlerts[type] || {}) };
  return { style: STYLES.includes(saved.style) ? saved.style : DEFAULT_STYLE, alerts };
}

// check one alert entry, missing fields are fine (they keep the old value)
// returns the cleaned entry and writes problems into `fields`
function checkEntry(entry, prefix, fields) {
  const clean = {};
  if (!isPlainObject(entry)) {
    fields[prefix] = 'Expected an object.';
    return clean;
  }
  for (const key of Object.keys(entry)) {
    if (!['enabled', 'message', 'durationSec', 'sound'].includes(key)) fields[`${prefix}.${key}`] = 'Unknown setting.';
  }
  if ('enabled' in entry) {
    if (typeof entry.enabled === 'boolean') clean.enabled = entry.enabled;
    else fields[`${prefix}.enabled`] = 'Must be on or off.';
  }
  if ('sound' in entry) {
    if (typeof entry.sound === 'boolean') clean.sound = entry.sound;
    else fields[`${prefix}.sound`] = 'Must be on or off.';
  }
  if ('message' in entry) {
    const text = typeof entry.message === 'string' ? cleanText(entry.message) : '';
    if (!text) fields[`${prefix}.message`] = "Message can't be empty.";
    else if (text.length > LIMITS.messageMax) fields[`${prefix}.message`] = `Keep it under ${LIMITS.messageMax} characters.`;
    else clean.message = text;
  }
  if ('durationSec' in entry) {
    const n = entry.durationSec;
    if (Number.isInteger(n) && n >= LIMITS.durationMin && n <= LIMITS.durationMax) clean.durationSec = n;
    else fields[`${prefix}.durationSec`] = `Pick ${LIMITS.durationMin} to ${LIMITS.durationMax} seconds.`;
  }
  return clean;
}

// PUT /api/settings body: { style?, alerts?: { follow?: {...}, ... } }
function validate(input) {
  const fields = {};
  const clean = {};
  if (!isPlainObject(input)) throw new AppError('INVALID_INPUT', 'body is not an object', { body: 'Expected a JSON object.' });

  for (const key of Object.keys(input)) {
    if (!['style', 'alerts'].includes(key)) fields[key] = 'Unknown setting.';
  }
  if ('style' in input) {
    if (STYLES.includes(input.style)) clean.style = input.style;
    else fields.style = 'Pick one of the stream styles.';
  }
  if ('alerts' in input) {
    if (!isPlainObject(input.alerts)) {
      fields.alerts = 'Expected an object.';
    } else {
      clean.alerts = {};
      for (const [type, entry] of Object.entries(input.alerts)) {
        if (!ALERT_TYPES.includes(type)) fields[`alerts.${type}`] = 'Unknown alert type.';
        else clean.alerts[type] = checkEntry(entry, `alerts.${type}`, fields);
      }
    }
  }

  if (Object.keys(fields).length) throw new AppError('INVALID_INPUT', fields, fields);
  return clean;
}

// merge a valid change into what's stored, returns the full settings (srs 3.3.6)
function save(broadcasterId, input) {
  const change = validate(input);
  const user = userStore.get(broadcasterId);
  if (!user) throw new AppError('SESSION_EXPIRED', `no user ${broadcasterId}`);

  const next = current(user);
  if (change.style) next.style = change.style;
  for (const [type, entry] of Object.entries(change.alerts || {})) next.alerts[type] = { ...next.alerts[type], ...entry };

  userStore.upsert(broadcasterId, { settings: next });
  return next;
}

// POST /api/alerts/test body: { type, settings? } --> settings lets the alerts page test unsaved edits
function buildTestAlert(user, input) {
  const type = isPlainObject(input) ? input.type : undefined;
  if (!ALERT_TYPES.includes(type)) {
    throw new AppError('INVALID_INPUT', `bad test type ${type}`, { type: 'Pick one of the alert types.' });
  }
  const fields = {};
  const draft = input.settings === undefined ? {} : checkEntry(input.settings, 'settings', fields);
  if (Object.keys(fields).length) throw new AppError('INVALID_INPUT', fields, fields);

  return {
    event: { ...SAMPLE_EVENTS[type], id: `test-${crypto.randomBytes(6).toString('hex')}`, ts: Date.now(), test: true },
    settings: { ...current(user).alerts[type], ...draft, enabled: true } // a test always plays, even if that type is off
  };
}

module.exports = { current, validate, save, buildTestAlert, ALERT_TYPES, STYLES, DEFAULT_ALERTS, LIMITS };