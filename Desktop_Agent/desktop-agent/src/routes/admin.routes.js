const express = require('express');

const {
    getPairedDevices
} = require('../services/database.service');

const {
    revokeAuthentication
} = require('../services/auth.service');

const {
    getLogs,
    clearLogs
} = require('../controllers/logs.controller');

const {
    getSettings,
    updateSettings
} = require('../controllers/settings.controller');

const {
    authenticateLocalAdminOrBearer
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const { sendError } = require('../utils/http.util');

const router = express.Router();

// Paired controller token, or a Desktop UI local admin session (loopback + HTTPS only).
router.use(authenticateLocalAdminOrBearer);
router.use(sensitiveActionLimiter);

// GET /admin/devices
router.get('/devices', (req, res) => {
    try {
        const devices = getPairedDevices();

        return res.status(200).json({
            success: true,
            data: {
                devices
            }
        });
    } catch (error) {
        console.error('[ADMIN] Failed to load devices:', error);
        return sendError(res, error, 'Unable to load connected devices.', 500);
    }
});

// POST /admin/devices/disconnect
router.post('/devices/disconnect', (req, res) => {
    try {
        const targetDeviceId = typeof req.body?.deviceId === 'string' && req.body.deviceId.trim()
            ? req.body.deviceId.trim()
            : undefined;
        revokeAuthentication(targetDeviceId);
        console.log('[ADMIN] Device disconnected and session revoked.');

        return res.status(200).json({
            success: true,
            message: 'Connected device disconnected successfully.'
        });
    } catch (error) {
        console.error('[ADMIN] Device disconnect error:', error);
        return sendError(res, error, 'Unable to disconnect device.', 500);
    }
});

// Logs
router.get('/logs', getLogs);
router.delete('/logs', clearLogs);

// Settings
router.get('/settings', getSettings);
router.put('/settings', updateSettings);

module.exports = router;
