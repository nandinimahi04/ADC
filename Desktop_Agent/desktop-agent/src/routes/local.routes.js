const express = require('express');

const {
    executeApplicationCommand
} = require('../services/application.service');

const {
    controlSystem
} = require('../controllers/system.controller');

const {
    authenticateLocalOrBearer
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const {
    getObjectBody,
    requireNonEmptyString,
    sendError
} = require('../utils/http.util');

const router = express.Router();

router.use(authenticateLocalOrBearer);
router.use(sensitiveActionLimiter);

router.post('/application', async (req, res) => {
    try {
        const body = getObjectBody(req);
        const action = requireNonEmptyString(body.action, 'action', 32);
        const application = requireNonEmptyString(body.application, 'application', 64);

        const result = await executeApplicationCommand(action, application);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[LOCAL APPLICATION] Error:', error);
        return sendError(res, error, 'Unable to execute application command.', 500);
    }
});

router.post('/system', controlSystem);

module.exports = router;
