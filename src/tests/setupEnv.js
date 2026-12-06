// fake .env values for jest so tests never depend on real .env and data
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.TWITCH_CLIENT_ID = 'test-client-id';
process.env.TWITCH_CLIENT_SECRET = 'test-client-secret';
process.env.TWITCH_REDIRECT_URI = 'http://localhost:3000/auth/callback';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.DATA_KEY = crypto.randomBytes(32).toString('hex');
process.env.DATA_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp28-jest-')), 'store.enc');
process.env.FRONTEND_URL = 'http://localhost:5173';
// an empty folder, so a local frontend build never changes what the api tests see (frontendServe.test.js sets its own)
process.env.FRONTEND_DIST = fs.mkdtempSync(path.join(os.tmpdir(), 'sp28-no-frontend-'));
process.env.NODE_ENV = 'test';
// high limits so normal tests never hit the rate limiter (security.test.js checks it with low ones)
process.env.AUTH_RATE_LIMIT = '1000';
process.env.API_RATE_LIMIT = '10000';