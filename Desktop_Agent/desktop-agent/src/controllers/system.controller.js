const {
    SYSTEM_COMMANDS,
    executeSystemCommand,
    cleanupTempFiles
} = require('../services/system.service');

const {
    assertOperationConfirmed
} = require('../services/confirmation.service');

const {
    getSystemInfoAsync
} = require('../config/device.config');

const {
    HttpError,
    getObjectBody,
    requireNonEmptyString,
    sendError
} = require('../utils/http.util');

async function getSystemInfo(req, res) {
    res.set(
        'Cache-Control',
        'no-store, no-cache, must-revalidate, proxy-revalidate'
    );
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');

    try {
        const data = await getSystemInfoAsync();

        return res.status(200).json({
            success: true,
            data
        });
    } catch (error) {
        console.error('System information error:', error);
        return sendError(res, error, 'Unable to get system information', 500);
    }
}

async function controlSystem(req, res) {
    try {
        const body = getObjectBody(req);
        const command = requireNonEmptyString(body.command, 'command', 32).toLowerCase();

        if (!Object.prototype.hasOwnProperty.call(SYSTEM_COMMANDS, command)) {
            throw new HttpError(
                400,
                `Invalid command. Allowed: ${Object.keys(SYSTEM_COMMANDS).join(', ')}`
            );
        }

        if (req.device) {
            assertOperationConfirmed(req, 'system.power', { command });
        }

        const result = await executeSystemCommand(command);

        return res.status(200).json({
            success: true,
            message: `${command} executed successfully`,
            data: result
        });
    } catch (error) {
        console.error('System Controller Error:', error);
        const defaultStatus = error instanceof HttpError ? error.statusCode : 500;
        return sendError(res, error, 'Failed to execute system command', defaultStatus);
    }
}

async function cleanupTemp(req, res) {
    try {
        // Phones must confirm (server-issued token); the local Desktop UI session is already explicit.
        if (req.device) {
            assertOperationConfirmed(req, 'system.cleanup_temp', {});
        }

        const result = await cleanupTempFiles();

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('Temporary file cleanup error:', error);
        const defaultStatus = error instanceof HttpError ? error.statusCode : 500;
        return sendError(res, error, 'Failed to clean temporary files', defaultStatus);
    }
}

module.exports = {
    getSystemInfo,
    controlSystem,
    cleanupTemp
};
