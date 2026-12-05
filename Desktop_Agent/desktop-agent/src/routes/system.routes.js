const express = require('express');

const {
    getSystemInfo,
    controlSystem,
    cleanupTemp
} = require('../controllers/system.controller');

const {
    authenticateRequest,
    authenticateLocalAdminOrBearer
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const router = express.Router();

// POST /system/cleanup-temp
// Paired controller token, or a Desktop UI local admin session (loopback + HTTPS only).
router.post('/cleanup-temp', authenticateLocalAdminOrBearer, sensitiveActionLimiter, cleanupTemp);

// Every other /system route: paired controller token only (unchanged).
router.use(authenticateRequest);
router.use(sensitiveActionLimiter);

// GET /system/info
router.get('/info', getSystemInfo);

// POST /system
router.post('/', controlSystem);

module.exports = router;
