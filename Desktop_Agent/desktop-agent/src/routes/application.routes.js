const express = require('express');

const {
    executeApplication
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

module.exports = router;
