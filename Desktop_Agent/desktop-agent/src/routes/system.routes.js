const express = require('express');

const {
    getSystemInfo,
    controlSystem,
    cleanupTemp
} = require('../controllers/system.controller');

const {
    authenticateRequest
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const router = express.Router();

router.use(authenticateRequest);
router.use(sensitiveActionLimiter);

// GET /system/info
router.get('/info', getSystemInfo);

// POST /system
router.post('/', controlSystem);

// POST /system/cleanup-temp
router.post('/cleanup-temp', cleanupTemp);

module.exports = router;
