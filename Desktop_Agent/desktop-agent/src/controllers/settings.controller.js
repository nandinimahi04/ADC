const {
    getSetting,
    setSetting,
    pruneCommandHistory
} = require('../services/database.service');

const {
    assertOperationConfirmed
} = require('../services/confirmation.service');

const {
    getAllowedRoots,
    isSensitivePath,
    cleanPath
} = require('../services/file.service');

const {
    HttpError,
    getObjectBody,
    sendError
} = require('../utils/http.util');

function getSettings(req, res) {
    try {
        const settings = {
            agentName: getSetting('agentName') || 'AI Desktop Controller',
            logRetention: getSetting('logRetention') || '1000',
            autoStart: getSetting('autoStart') || 'false',
            allowedDirectories: getAllowedRoots()
        };

        return res.status(200).json({
            success: true,
            data: {
                settings
            }
        });
    } catch (error) {
        console.error('[SETTINGS] Failed to load settings:', error);
        return sendError(res, error, 'Unable to load settings.', 500);
    }
}

function updateSettings(req, res) {
    try {
        const body = getObjectBody(req);
        const { agentName, logRetention, autoStart, allowedDirectories } = body;

        const updates = [];

        if (agentName !== undefined) {
            if (typeof agentName !== 'string') {
                throw new HttpError(400, 'agentName must be a string.');
            }
            const name = agentName.trim();
            if (!name || name.length > 100) {
                throw new HttpError(400, 'Agent name must be between 1 and 100 characters.');
            }
            updates.push(['agentName', name]);
        }

        let newRetention = null;
        if (logRetention !== undefined) {
            const parsed = Number(logRetention);
            if (!Number.isInteger(parsed) || parsed < 100 || parsed > 10000) {
                throw new HttpError(400, 'logRetention must be an integer between 100 and 10000.');
            }
            newRetention = parsed;
            updates.push(['logRetention', String(parsed)]);
        }

        if (autoStart !== undefined) {
            let normalizedAutoStart;
            if (typeof autoStart === 'boolean') {
                normalizedAutoStart = String(autoStart);
            } else if (typeof autoStart === 'string' && /^(true|false)$/i.test(autoStart.trim())) {
                normalizedAutoStart = autoStart.trim().toLowerCase();
            } else {
                throw new HttpError(400, 'autoStart must be a boolean or "true"/"false".');
            }
            updates.push(['autoStart', normalizedAutoStart]);
        }

        if (allowedDirectories !== undefined) {
            if (!Array.isArray(allowedDirectories) || allowedDirectories.length === 0) {
                throw new HttpError(400, 'allowedDirectories must be a non-empty array of paths.');
            }
            const cleanedRoots = allowedDirectories.map((dir) => {
                const normalized = cleanPath(String(dir));
                if (isSensitivePath(normalized) || /^[a-z]:\\$/i.test(normalized)) {
                    throw new HttpError(403, `Directory cannot be allowlisted: ${normalized}`);
                }
                return normalized;
            });
            updates.push(['allowedDirectories', JSON.stringify(cleanedRoots)]);
        }

        if (req.device) {
            assertOperationConfirmed(req, 'settings.update', body);
        }

        for (const [key, value] of updates) {
            setSetting(key, value);
        }
        if (newRetention !== null) {
            pruneCommandHistory(newRetention);
        }

        return res.status(200).json({
            success: true,
            message: 'Settings saved successfully.'
        });
    } catch (error) {
        console.error('[SETTINGS] Failed to save settings:', error);
        return sendError(res, error, 'Unable to save settings.', 500);
    }
}

module.exports = {
    getSettings,
    updateSettings
};
