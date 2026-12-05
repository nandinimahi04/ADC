const express = require('express');

const {
    authenticateRequest,
    authenticateLocalAdminOrBearer
} = require('../middleware/auth.middleware');

const { createRateLimiter } = require('../middleware/rate-limit.middleware');
const { getAiStatus, createPlan } = require('../ai/ai.service');
const { addCommandHistory } = require('../services/database.service');
const { safeLogError } = require('../utils/logger.util');

const router = express.Router();

const aiPlanLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 20,
    keyPrefix: 'ai-plan',
    message: 'Too many AI requests. Please wait a minute.'
});

/**
 * GET /ai/status
 * Paired phone, or the Desktop UI (local admin session).
 */
router.get('/status', authenticateLocalAdminOrBearer, async (req, res) => {
    try {
        const status = await getAiStatus();
        return res.status(200).json({ success: true, data: status });
    } catch (error) {
        safeLogError('[AI] status failed:', error);
        return res.status(500).json({ success: false, message: 'Unable to read AI status.' });
    }
});

/**
 * POST /ai/plan  { "text": "..." }
 * Paired phone only. Returns a validated plan; it does NOT execute anything.
 * The phone runs the steps through the normal typed routes, asking the user
 * first, with server-bound confirmation challenges for high-risk steps.
 */
router.post('/plan', authenticateRequest, aiPlanLimiter, async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    try {
        const plan = await createPlan(body.text);

        // History never stores the user's words, only what was proposed.
        addCommandHistory({
            commandType: 'ai',
            command: 'plan',
            status: 'success',
            message: `tools=${plan.steps.map(s => s.tool).join(',') || 'none'} risk=${plan.risk} model=${plan.model} ms=${plan.latencyMs}`
        });

        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).json({ success: true, data: plan });
    } catch (error) {
        const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
        if (status >= 500 && status !== 503) {
            safeLogError('[AI] plan failed:', error);
        }
        if (status === 422 || status === 503) {
            addCommandHistory({ commandType: 'ai', command: 'plan', status: 'failed', message: String(error.code || 'AI_ERROR') });
        }
        return res.status(status).json({
            success: false,
            code: error.code || 'AI_ERROR',
            fallback: 'rules',
            message: status === 500 ? 'Unable to create an AI plan.' : error.message
        });
    }
});

module.exports = router;
