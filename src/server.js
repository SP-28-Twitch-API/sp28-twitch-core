const env = require('./config/env');
const app = require('./app');
const userStore = require('./store/userStore');
const overlayHub = require('./services/overlayHub');
const eventSub = require('./services/eventSub');

const PORT = env.port;

// boot server
const server = app.listen(PORT, () => {
  console.log(` SP-28 StreamPulse Backend running on port ${PORT}`);
  console.log(` Login: http://localhost:${PORT}/auth/login`);
  console.log(` Health: http://localhost:${PORT}/health`);
  if (app.locals.servesFrontend) console.log(` App: http://localhost:${PORT} (built frontend, one port)`);
  console.log(` After login you'll be sent to: ${env.frontendUrl}/dashboard`);
  if (!env.eventSub.enabled) console.log(' Live Twitch events: off (EVENTSUB_ENABLED=false)');
  else if (env.eventSub.mock) console.log(` Live Twitch events: Twitch CLI mock at ${env.eventSub.wsUrl}`);
  eventSub.startAll(); // listen for every streamer who is still connected
});

// websocket upgrades: /ws/overlay goes to the obs overlay hub, anything else is refused
server.on('upgrade', (req, socket, head) => {
  if (overlayHub.handleUpgrade(req, socket, head)) return;
  socket.destroy();
});

// save the store before exiting so nothing written in the last 250ms is lost
const shutdown = (signal) => {
  console.log(`\n[Server] ${signal} received, saving data and shutting down...`);
  userStore.flush();
  eventSub.stopAll();
  overlayHub.close(); // open overlays would keep server.close() waiting
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// nodemon restarts with SIGUSR2, save first then let it restart
process.once('SIGUSR2', () => {
  userStore.flush();
  process.kill(process.pid, 'SIGUSR2');
});