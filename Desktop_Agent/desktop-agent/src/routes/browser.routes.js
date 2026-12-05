const express = require('express');

const {
    openWebsite,
    webSearch
} = require('../services/browser.service');

const {
    authenticateRequest
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const {
    getObjectBody,
    sendError
} = require('../utils/http.util');

const router = express.Router();

router.use(authenticateRequest);
router.use(sensitiveActionLimiter);

router.post('/open', async (req, res) => {
    const body = getObjectBody(req);
    try {
        const result = await openWebsite(body.url, body.browser);
        return res.json({ success: true, message: result.message, data: result });
    } catch (error) {
        return sendError(res, error, 'Unable to open the website', 500);
    }
});

router.post('/search', async (req, res) => {
    const body = getObjectBody(req);
    try {
        const result = await webSearch(body.query, body.browser, body.engine);
        return res.json({ success: true, message: result.message, data: result });
    } catch (error) {
        return sendError(res, error, 'Unable to start the web search', 500);
    }
});

module.exports = router;
