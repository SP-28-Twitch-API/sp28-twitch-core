// load and check .env before anything else
const env = require('./config/env');
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const authRoutes = require('./routes/authRoutes');
const apiRoutes = require('./routes/apiRoutes');
const errorHandler = require('./middleware/errorHandler');
const { securityHeaders } = require('./middleware/security');
const { createAuthLimiter, createApiLimiter } = require('./middleware/rateLimits');
const userStore = require('./store/userStore');

// the express app without listen(), so tests can use it directly
const app = express();
app.disable('x-powered-by');

// security headers on every response (srs 4.1)
app.use(securityHeaders);

// only our own frontend may call the api with cookies
app.use(cors({ origin: env.frontendUrl, credentials: true }));
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser(env.sessionSecret)); // the secret signs the login cookies

app.use('/auth', createAuthLimiter());
app.use(authRoutes);
app.use('/api', createApiLimiter(), apiRoutes);

// sanity check route
app.get('/health', (req, res) => {
  res.json({ status: 'healthy', timestamp: new Date().toISOString(), streamers: userStore.list().length });
});

// one-port mode: serve the built react app (npm run build) next to the api
// hashed files in /assets never change, so browsers keep them for a year, index.html is always re-checked
const indexHtml = path.join(env.frontendDist, 'index.html');
app.locals.servesFrontend = fs.existsSync(indexHtml);
if (app.locals.servesFrontend) {
  app.use('/assets', express.static(path.join(env.frontendDist, 'assets'), { maxAge: '1y', immutable: true }));
  app.use(express.static(env.frontendDist, { index: false }));
  // every other GET is a page of the react app (/dashboard, /overlay/<token>, ...), the router picks it
  app.get(/^\/(?!(?:api|auth|ws|assets)(?:\/|$)|health$)/, (req, res) => {
    res.set('Cache-Control', 'no-cache').sendFile(indexHtml);
  });
}

app.use(errorHandler);

module.exports = app;