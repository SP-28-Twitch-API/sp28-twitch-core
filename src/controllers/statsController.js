const statsService = require('../services/statsService');

// GET /api/stats: followers, subs, bits and live status for the dashboard (srs 3.2.2, 3.2.3)
exports.getStats = async (req, res) => {
  res.set('Cache-Control', 'no-store'); // the server already caches, the browser shouldn't
  res.json(await statsService.getStats(req.user));
};