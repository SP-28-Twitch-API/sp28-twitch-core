// tests set their own values (src/tests/setupEnv.js) and never read a developer's .env
if (process.env.NODE_ENV !== 'test') require('dotenv').config({ quiet: true });
const path = require('path');

// keys the server cannot run without
const REQUIRED = [
  'TWITCH_CLIENT_ID',
  'TWITCH_CLIENT_SECRET',
  'TWITCH_REDIRECT_URI',
  'SESSION_SECRET',
  'DATA_KEY'
];

const missing = REQUIRED.filter((key) => !process.env[key] || !process.env[key].trim());
if (missing.length) {
  console.error('\n[env] Missing required values in .env:');
  missing.forEach((key) => console.error(`  - ${key}`));
  console.error('Copy .env.example to .env and fill these in, then restart.\n');
  process.exit(1);
}

// data key has to be exactly 32 bytes (64 hex chars) for aes-256
if (!/^[0-9a-fA-F]{64}$/.test(process.env.DATA_KEY)) {
  console.error('[env] DATA_KEY must be 64 hex characters (32 bytes).');
  console.error("Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"");
  process.exit(1);
}

const port = Number(process.env.PORT) || 3000;

// eventsub can point at the twitch cli mock server for testing (sdd 5.2)
// the subscriptions url gets the streamer's token, so only twitch itself or this computer are allowed
const EVENTSUB_WS_URL = process.env.EVENTSUB_WS_URL || 'wss://eventsub.wss.twitch.tv/ws';
const EVENTSUB_SUBSCRIPTIONS_URL = process.env.EVENTSUB_SUBSCRIPTIONS_URL || 'https://api.twitch.tv/helix/eventsub/subscriptions';
const isTwitchOrLocal = (value, twitchPrefix) => {
  try {
    const url = new URL(value);
    return value.startsWith(twitchPrefix) || ['127.0.0.1', 'localhost'].includes(url.hostname);
  } catch {
    return false;
  }
};
if (!isTwitchOrLocal(EVENTSUB_WS_URL, 'wss://eventsub.wss.twitch.tv/')
  || !isTwitchOrLocal(EVENTSUB_SUBSCRIPTIONS_URL, 'https://api.twitch.tv/helix/')) {
  console.error('[env] EVENTSUB_WS_URL and EVENTSUB_SUBSCRIPTIONS_URL must be Twitch or localhost (Twitch CLI mock).');
  process.exit(1);
}

module.exports = {
  port,
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',
  twitch: {
    clientId: process.env.TWITCH_CLIENT_ID,
    clientSecret: process.env.TWITCH_CLIENT_SECRET,
    redirectUri: process.env.TWITCH_REDIRECT_URI
  },
  sessionSecret: process.env.SESSION_SECRET,
  dataKey: Buffer.from(process.env.DATA_KEY, 'hex'),
  dataFile: process.env.DATA_FILE || 'data/store.enc',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
    // built react app (npm run build), express serves it when it exists so everything runs on one port
  frontendDist: path.resolve(process.env.FRONTEND_DIST || path.join(__dirname, '..', '..', 'frontend', 'dist')),

  eventSub: {
    // off in jest so logging in during tests never connects to twitch, EVENTSUB_ENABLED=false turns it off anywhere
    enabled: process.env.EVENTSUB_ENABLED ? process.env.EVENTSUB_ENABLED !== 'false' : process.env.NODE_ENV !== 'test',
    wsUrl: EVENTSUB_WS_URL,
    subscriptionsUrl: EVENTSUB_SUBSCRIPTIONS_URL,
    mock: !EVENTSUB_WS_URL.startsWith('wss://eventsub.wss.twitch.tv/')
  },

  // requests per minute per ip (srs 4.1), tests raise these so they never get blocked
  authRateLimit: Number(process.env.AUTH_RATE_LIMIT) || 10,
  apiRateLimit: Number(process.env.API_RATE_LIMIT) || 120
};