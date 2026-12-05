const express = require('express');

const {
    getSettings,
    updateSettings
} = require('../controllers/settings.controller');

const {
    authenticateRequest
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const router = express.Router();

router.use(authenticateRequest);
router.use(sensitiveActionLimiter);

router.get('/', getSettings);
router.put('/', updateSettings);

module.exports = router;
