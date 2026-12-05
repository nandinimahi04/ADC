const {
    validateAccessToken
} = require('../services/auth.service');

const {
    touchPairedDevice
} = require('../services/database.service');

const { isLoopbackIp } = require('../utils/network.util');
const { safeLogError } = require('../utils/logger.util');

function isLocalhostRequest(req) {
    if (
        req.headers['x-forwarded-for'] ||
        req.headers['forwarded'] ||
        req.headers['x-real-ip']
    ) {
        return false;
    }

    const remoteAddress = req.socket?.remoteAddress || req.ip || '';
    return isLoopbackIp(remoteAddress);
}

/**
 * Restricts an endpoint exclusively to loopback requests from the host PC.
 */
function requireLocalhost(req, res, next) {
    if (!isLocalhostRequest(req)) {
        return res.status(403).json({
            success: false,
            message: 'This operation is only permitted from the local host machine.'
        });
    }

    return next();
}

/**
 * Authentication middleware.
 *
 * Expected header:
 * Authorization: Bearer <access-token>
 */
function authenticateRequest(req, res, next) {
    try {
        const authorization = req.headers.authorization;

        if (typeof authorization !== 'string' || !authorization.trim()) {
            return res.status(401).json({
                success: false,
                message: 'Authorization header is required'
            });
        }

        const parts = authorization.trim().split(/\s+/);

        if (parts.length !== 2 || !/^Bearer$/i.test(parts[0]) || !parts[1]) {
            return res.status(401).json({
                success: false,
                message: 'Invalid authorization format'
            });
        }

        const accessToken = parts[1].trim();
        const authentication = validateAccessToken(accessToken);

        if (!authentication.valid) {
            return res.status(401).json({
                success: false,
                message: authentication.message
            });
        }

        try {
            touchPairedDevice(authentication.device.deviceId);
        } catch (touchError) {
            safeLogError('[AUTH] Failed to update device last_seen_at:', touchError);
        }

        req.device = authentication.device;
        req.accessToken = accessToken;
        return next();
    } catch (error) {
        safeLogError('Authentication Middleware Error:', error);

        return res.status(500).json({
            success: false,
            message: 'Authentication failed'
        });
    }
}

/**
 * Allows local Desktop UI requests from loopback addresses without a mobile token,
 * while requiring Bearer authentication for any remote LAN caller.
 */
function authenticateLocalOrBearer(req, res, next) {
    if (isLocalhostRequest(req)) {
        return next();
    }

    return authenticateRequest(req, res, next);
}

module.exports = {
    authenticateRequest,
    authenticateLocalOrBearer,
    requireLocalhost,
    isLocalhostRequest
};
