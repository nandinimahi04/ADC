const crypto = require('crypto');

const {
    createConfirmationChallenge,
    consumeConfirmationChallenge,
    purgeExpiredConfirmations
} = require('./database.service');
const { hashToken } = require('./auth.service');
const { HttpError } = require('../utils/http.util');

const CONFIRMATION_TTL_MS = Number(process.env.ADC_CONFIRM_TTL_MS) || 60 * 1000;

const OPERATION_RISK = {
    'system.power': 'CRITICAL',
    'files.delete': 'CRITICAL',
    'settings.update': 'CRITICAL',
    'application.close': 'HIGH',
    'files.close': 'HIGH',
    'logs.clear': 'HIGH',
    'system.cleanup_temp': 'HIGH',
    'files.move': 'HIGH',
    'clipboard.read': 'HIGH',
    'clipboard.clear': 'HIGH',
    'application.open': 'MEDIUM',
    'application.switch': 'MEDIUM',
    'files.open': 'MEDIUM',
    'files.mkdir': 'MEDIUM',
    'files.rename': 'MEDIUM',
    'files.copy': 'MEDIUM',
    'browser.open': 'MEDIUM',
    'system.info': 'LOW',
    'files.list': 'LOW',
    'files.drives': 'LOW',
    'files.search': 'LOW',
    'application.list': 'LOW',
    'logs.read': 'LOW',
    'input.keyboard': 'LOW',
    'input.mouse': 'LOW'
};

function getRiskLevel(operation) {
    return OPERATION_RISK[operation] || 'HIGH';
}

function requiresConfirmation(operation) {
    const risk = getRiskLevel(operation);
    return risk === 'CRITICAL' || risk === 'HIGH';
}

function stableSortValue(value) {
    if (value === null || value === undefined) {
        return null;
    }
    if (Array.isArray(value)) {
        return value.map(stableSortValue);
    }
    if (typeof value === 'object') {
        const sorted = {};
        for (const key of Object.keys(value).sort()) {
            const v = value[key];
            if (v !== undefined) {
                sorted[key] = stableSortValue(v);
            }
        }
        return sorted;
    }
    if (typeof value === 'string') {
        return value.trim();
    }
    return value;
}

function normalizeOperationArgs(operation, args) {
    const raw = args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : {};
    if (operation && operation.startsWith('files.')) {
        for (const key of ['path', 'destination']) {
            if (typeof raw[key] === 'string' && raw[key].trim()) {
                raw[key] = raw[key].trim().replace(/\//g, '\\').toLowerCase();
            }
        }
    }
    return raw;
}

function hashCanonicalArgs(args, operation = '') {
    const normalized = stableSortValue(normalizeOperationArgs(operation, args));
    return crypto
        .createHash('sha256')
        .update(JSON.stringify(normalized), 'utf8')
        .digest('hex');
}

function issueConfirmationChallenge({ device, operation, args }) {
    if (!device || !device.sessionId || !device.deviceId) {
        throw new HttpError(401, 'Authenticated device session is required for confirmation.');
    }

    if (typeof operation !== 'string' || !Object.prototype.hasOwnProperty.call(OPERATION_RISK, operation)) {
        throw new HttpError(400, 'Unknown operation for confirmation challenge.');
    }

    purgeExpiredConfirmations();

    const challengeId = crypto.randomUUID();
    const confirmToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(confirmToken);
    const argsHash = hashCanonicalArgs(args, operation);
    const riskLevel = getRiskLevel(operation);
    const createdAt = new Date(Date.now());
    const expiresAt = new Date(createdAt.getTime() + CONFIRMATION_TTL_MS);

    createConfirmationChallenge({
        challengeId,
        tokenHash,
        sessionId: device.sessionId,
        deviceId: device.deviceId,
        operation,
        argsHash,
        riskLevel,
        expiresAt: expiresAt.toISOString(),
        createdAt: createdAt.toISOString()
    });

    return {
        challengeId,
        confirmToken,
        operation,
        riskLevel,
        argsHash,
        expiresAt: expiresAt.toISOString()
    };
}

function extractConfirmToken(req) {
    const headerToken = req.headers['x-adc-confirm-token'];
    if (typeof headerToken === 'string' && headerToken.trim()) {
        return headerToken.trim();
    }
    if (req.body && typeof req.body.confirmationToken === 'string' && req.body.confirmationToken.trim()) {
        return req.body.confirmationToken.trim();
    }
    return '';
}

function assertOperationConfirmed(req, operation, args) {
    if (!requiresConfirmation(operation)) {
        return;
    }

    if (!req.device || !req.device.sessionId || !req.device.deviceId) {
        throw new HttpError(401, 'Authenticated session is required.');
    }

    const token = extractConfirmToken(req);
    if (!token) {
        throw new HttpError(
            403,
            `Confirmation token is required for ${operation} (${getRiskLevel(operation)}).`
        );
    }

    const tokenHash = hashToken(token);
    const argsHash = hashCanonicalArgs(args, operation);
    const result = consumeConfirmationChallenge({
        tokenHash,
        sessionId: req.device.sessionId,
        deviceId: req.device.deviceId,
        operation,
        argsHash,
        nowIso: new Date(Date.now()).toISOString()
    });

    if (!result.valid) {
        throw new HttpError(403, result.reason || 'Confirmation check failed.');
    }
}

module.exports = {
    CONFIRMATION_TTL_MS,
    OPERATION_RISK,
    getRiskLevel,
    requiresConfirmation,
    hashCanonicalArgs,
    issueConfirmationChallenge,
    assertOperationConfirmed
};
