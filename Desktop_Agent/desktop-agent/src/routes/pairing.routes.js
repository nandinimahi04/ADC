const express = require('express');

const {
    generatePairingQR,
    verifyDevicePairing,
    refreshSessionToken,
    getStatus,
    unpair
} = require('../controllers/pairing.controller');

const {
    authenticateRequest,
    authenticateLocalOrBearer,
    requireLocalhost,
    requireLocalAdminOverTls
} = require('../middleware/auth.middleware');

const {
    pairingGenerateLimiter,
    pairingVerifyLimiter,
    sensitiveActionLimiter,
    authRefreshLimiter
} = require('../middleware/rate-limit.middleware');

const router = express.Router();

// POST /pair (local host only — prevents remote LAN attackers from minting pairing tokens).
// Over HTTPS it also requires a Desktop UI admin session (other local programs cannot mint codes).
router.post('/', requireLocalhost, requireLocalAdminOverTls, pairingGenerateLimiter, generatePairingQR);

// POST /pair/verify (rate-limited LAN endpoint for QR pairing verification)
router.post('/verify', pairingVerifyLimiter, verifyDevicePairing);

// POST /pair/refresh (authenticated token rotation)
router.post('/refresh', authenticateRequest, authRefreshLimiter, refreshSessionToken);

// GET /pair/status (local host UI or authenticated paired device)
router.get('/status', authenticateLocalOrBearer, getStatus);

// POST /pair/unpair (protected)
router.post('/unpair', authenticateRequest, sensitiveActionLimiter, unpair);

module.exports = router;
