const eventSub = require('../services/eventSub');
const channelEvents = require('../services/channelEvents');
const overlayHub = require('../services/overlayHub');

// GET /api/events/status: is the live twitch connection up, which event types are on (srs 3.3.1)
exports.getStatus = (req, res) => {
  const id = req.user.broadcasterId;
  res.json({ ...eventSub.status(id), overlays: overlayHub.count(id) });
};

// GET /api/events/recent: last 50 live events, newest first (the dashboard feed uses this in step 8)
exports.getRecent = (req, res) => {
  res.json({ events: channelEvents.recent(req.user.broadcasterId) });
};