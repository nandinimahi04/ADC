const {
    DISPLAY_NAMES,
    normalizeApplicationName,
    executeApplicationCommand,
    listRunningApplications,
    switchToApplication
} = require('../services/application.service');

const {
    assertOperationConfirmed
} = require('../services/confirmation.service');

const {
    HttpError,
    getObjectBody,
    requireNonEmptyString,
    sendError
} = require('../utils/http.util');

async function executeApplication(req, res) {
    try {
        const body = getObjectBody(req);
        const action = requireNonEmptyString(body.action, 'action', 32).toLowerCase();
        const application = requireNonEmptyString(body.application, 'application', 64);
        const normalizedApplication = normalizeApplicationName(application);

        if (!['open', 'close'].includes(action)) {
            throw new HttpError(
                400,
                `Unsupported application action: ${action || '(empty)'}. Use "open" or "close".`
            );
        }

        if (!Object.prototype.hasOwnProperty.call(DISPLAY_NAMES, normalizedApplication)) {
            throw new HttpError(
                400,
                `Unsupported application: ${normalizedApplication || '(empty)'}.`
            );
        }

        if (action === 'close' && req.device) {
            assertOperationConfirmed(req, 'application.close', {
                action: 'close',
                application: normalizedApplication
            });
        }

        const result = await executeApplicationCommand(action, normalizedApplication);

        return res.status(200).json({
            success: true,
            message: result.message,
            data: {
                application: result.application,
                action: result.action,
                ...(result.pid !== undefined && { pid: result.pid }),
                ...(result.closedPids !== undefined && { closedPids: result.closedPids })
            },
            executedBy: req.device
        });
    } catch (error) {
        console.error('Application Controller Error:', error);
        return sendError(res, error, 'Application command failed', 500);
    }
}

async function listRunning(req, res) {
    try {
        const result = await listRunningApplications();
        return res.json({ success: true, data: result });
    } catch (error) {
        return sendError(res, error, 'Unable to list running applications', 500);
    }
}

async function switchApplication(req, res) {
    try {
        const body = getObjectBody(req);
        const application = requireNonEmptyString(body.application, 'application', 64);
        const result = await switchToApplication(application);
        return res.json({ success: true, message: result.message, data: result });
    } catch (error) {
        return sendError(res, error, 'Unable to switch application', 500);
    }
}

module.exports = {
    executeApplication,
    listRunning,
    switchApplication
};
