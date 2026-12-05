const express = require('express');

const {
    executeApplication,
    listRunning,
    switchApplication
} = require('../controllers/application.controller');

const {
    authenticateRequest
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const router = express.Router();

router.post(
    '/',
    authenticateRequest,
    sensitiveActionLimiter,
    executeApplication
);

router.get('/running', authenticateRequest, listRunning);

router.post(
    '/switch',
    authenticateRequest,
    sensitiveActionLimiter,
    switchApplication
);

module.exports = router;
