const express = require('express');

const {
    getLogs,
    clearLogs
} = require('../controllers/logs.controller');

const {
    authenticateRequest
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const router = express.Router();

router.use(authenticateRequest);
router.use(sensitiveActionLimiter);

router.get('/', getLogs);
router.delete('/', clearLogs);

module.exports = router;
