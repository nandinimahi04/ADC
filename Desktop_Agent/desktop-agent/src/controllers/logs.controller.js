const {
    getCommandHistory,
    clearCommandHistory
} = require('../services/database.service');

const {
    assertOperationConfirmed
} = require('../services/confirmation.service');

const { HttpError, sendError } = require('../utils/http.util');

function parseLimit(rawLimit) {
    if (rawLimit === undefined || rawLimit === '') {
        return 150;
    }

    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
        throw new HttpError(400, 'limit must be an integer between 1 and 1000.');
    }

    return parsed;
}

function getLogs(req, res) {
    try {
        const limit = parseLimit(req.query?.limit);
        const logs = getCommandHistory(limit);

        return res.status(200).json({
            success: true,
            data: {
                logs
            }
        });
    } catch (error) {
        console.error('[LOGS] Failed to load logs:', error);
        return sendError(res, error, 'Unable to load command logs.', 500);
    }
}

function clearLogs(req, res) {
    try {
        if (req.device) {
            assertOperationConfirmed(req, 'logs.clear', {});
        }
        clearCommandHistory();

        return res.status(200).json({
            success: true,
            message: 'Command history cleared successfully.'
        });
    } catch (error) {
        console.error('[LOGS] Failed to clear logs:', error);
        return sendError(res, error, 'Unable to clear command history.', 500);
    }
}

module.exports = {
    getLogs,
    clearLogs
};
