const settingsService = require('../services/settingsService');
const overlayHub = require('../services/overlayHub');

// GET /api/settings: stream style + every alert setting, defaults filled in (srs 3.3.4)
// saved: false means nothing was ever saved, so the frontend can move this browser's old settings up once
exports.getSettings = (req, res) => {
  res.json({ ...settingsService.current(req.user), saved: Boolean(req.user.settings) });
};

// PUT /api/settings: save, then update any open overlay right away (srs 3.3.5, 3.3.6)
exports.saveSettings = (req, res) => {
  const settings = settingsService.save(req.user.broadcasterId, req.body);
  const overlays = overlayHub.send(req.user.broadcasterId, { type: 'settings', settings });
  res.json({ settings, overlays });
};

// POST /api/alerts/test: play a sample alert on the streamer's obs overlay (srs 3.3.8)
exports.sendTestAlert = (req, res) => {
  const { event, settings } = settingsService.buildTestAlert(req.user, req.body);
  const delivered = overlayHub.send(req.user.broadcasterId, { type: 'alert', event, settings });
  res.json({ delivered });
};