const express = require('express');

const {
    requireLocalhost,
    requireTls,
    requireLocalAdmin
} = require('../middleware/auth.middleware');

const { createRateLimiter } = require('../middleware/rate-limit.middleware');

const {
    exchangeLaunchCode,
    revokeAdminSession
} = require('../services/local-admin.service');

const router = express.Router();

const launchExchangeLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 10,
    keyPrefix: 'local-auth-exchange',
    message: 'Too many Desktop UI sign-in attempts. Please wait a minute.'
});

// Every local-auth endpoint is loopback-only and HTTPS-only.
router.use(requireLocalhost);
router.use(requireTls);

/**
 * POST /local-auth/session
 * Body: { code: "<single-use launch code>" }
 * Returns a local admin session token for the Desktop UI.
 */
router.post('/session', launchExchangeLimiter, (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const result = exchangeLaunchCode(code);

    if (!result.valid) {
        return res.status(401).json({
            success: false,
            message: result.message
        });
    }

    res.set('Cache-Control', 'no-store');
    return res.status(201).json({
        success: true,
        data: {
            token: result.token,
            expiresAt: result.expiresAt,
            idleTimeoutMs: result.idleTimeoutMs
        }
    });
});

/** GET /local-auth/session — checks the current session (and refreshes its idle timer). */
router.get('/session', requireLocalAdmin, (req, res) => {
    res.set('Cache-Control', 'no-store');
    return res.status(200).json({ success: true, data: { active: true } });
});

/** DELETE /local-auth/session — signs the Desktop UI out. */
router.delete('/session', requireLocalAdmin, (req, res) => {
    revokeAdminSession(req.accessToken);
    return res.status(200).json({ success: true, message: 'Signed out.' });
});

module.exports = router;
