const express = require('express');

const {
    createChallenge
} = require('../controllers/confirmation.controller');

const {
    authenticateRequest
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const router = express.Router();

router.use(authenticateRequest);
router.use(sensitiveActionLimiter);

router.post('/challenge', createChallenge);

module.exports = router;
