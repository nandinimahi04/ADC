const express = require('express');

const {
    readClipboard,
    clearClipboard
} = require('../services/clipboard.service');

const {
    assertOperationConfirmed
} = require('../services/confirmation.service');

const {
    authenticateRequest
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const {
    sendError
} = require('../utils/http.util');

const router = express.Router();

router.use(authenticateRequest);
router.use(sensitiveActionLimiter);

// POST (not GET) so the read is never cached, prefetched or repeated by accident,
// and so it can carry the confirmation token.
router.post('/read', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        if (req.device) {
            assertOperationConfirmed(req, 'clipboard.read', {});
        }
        const result = await readClipboard();
        return res.json({ success: true, data: result });
    } catch (error) {
        return sendError(res, error, 'Unable to read the clipboard', 500);
    }
});

router.post('/clear', async (req, res) => {
    try {
        if (req.device) {
            assertOperationConfirmed(req, 'clipboard.clear', {});
        }
        const result = await clearClipboard();
        return res.json({ success: true, message: result.message, data: result });
    } catch (error) {
        return sendError(res, error, 'Unable to clear the clipboard', 500);
    }
});

module.exports = router;
