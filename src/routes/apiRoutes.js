const express = require('express');
const router = express.Router();
const { requireSession } = require('../middleware/session');
const { AppError } = require('../utils/errors');
const account = require('../controllers/accountController');
const stats = require('../controllers/statsController');
const settings = require('../controllers/settingsController');
const events = require('../controllers/eventsController');

// everything under /api needs a logged in streamer (srs 4.1)
router.use(requireSession);

router.get('/me', account.getMe);
router.get('/user/profile', account.getMe); // old name from the first auth pr

router.get('/stats', stats.getStats);

router.get('/settings', settings.getSettings);
router.put('/settings', settings.saveSettings);
router.post('/alerts/test', settings.sendTestAlert);

router.get('/events/status', events.getStatus);
router.get('/events/recent', events.getRecent);
router.get('/events/stream', events.stream);
router.post('/events/replay', events.replay);

router.get('/overlay', account.getOverlay);
router.post('/overlay/regenerate', account.regenerateOverlay);
router.post('/settings/overlay/regenerate', account.regenerateOverlay); // name used in the sdd

router.post('/account/disconnect', account.disconnect);
router.post('/settings/disconnect', account.disconnect); // name used in the sdd
router.delete('/account', account.deleteAccount);

// unknown /api route -> json 404 instead of html
router.use((req, res, next) => next(new AppError('NOT_FOUND')));

module.exports = router;