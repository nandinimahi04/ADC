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
 * Local Desktop UI routes (/local/*, GET /pair/status).
 *
 * HTTPS mode (the supported configuration): a loopback caller must present
 * a Desktop UI admin session (see local-admin.service.js) — being on this
 * PC is no longer enough — and any other caller needs a paired-device token.
 *
 * Plain-HTTP development mode (no TLS certificate configured): phones cannot
 * pair with such an agent and the Desktop UI is not served, so the legacy
 * loopback trust is kept for local development only.
 */
function authenticateLocalOrBearer(req, res, next) {
    if (isLocalhostRequest(req) && !isTlsRequest(req)) {
        return next();
    }

    return authenticateLocalAdminOrBearer(req, res, next);
}

function isTlsRequest(req) {
    return Boolean(req.socket?.encrypted);
}

/**
 * Rejects requests that did not arrive over TLS. Used for Desktop UI
 * hosting and local admin sessions, which must never run over plain HTTP.
 */
function requireTls(req, res, next) {
    if (!isTlsRequest(req)) {
        return res.status(403).json({
            success: false,
            message: 'HTTPS is required. Configure the agent TLS certificate (see README).'
        });
    }
    return next();
}

function extractBearerToken(req) {
    const authorization = req.headers.authorization;
    if (typeof authorization !== 'string') {
        return null;
    }
    const parts = authorization.trim().split(/\s+/);
    if (parts.length !== 2 || !/^Bearer$/i.test(parts[0]) || !parts[1]) {
        return null;
    }
    return parts[1].trim();
}

/**
 * Accepts either:
 *   - a local admin session token (Desktop UI), only from loopback over TLS, or
 *   - a paired controller's access token (unchanged `authenticateRequest`).
 * Requests with neither are rejected exactly as `authenticateRequest` does.
 */
function authenticateLocalAdminOrBearer(req, res, next) {
    const token = extractBearerToken(req);

    if (token && isLocalhostRequest(req) && isTlsRequest(req)) {
        // Lazy require avoids a load-order cycle with services that import this module.
        const { validateAdminSession } = require('../services/local-admin.service');
        const adminSession = validateAdminSession(token);
        if (adminSession.valid) {
            req.localAdmin = true;
            req.accessToken = token;
            return next();
        }
    }

    return authenticateRequest(req, res, next);
}

/**
 * Requires a valid local admin session (loopback + TLS). Paired-phone tokens
 * are not accepted.
 */
function requireLocalAdmin(req, res, next) {
    const token = extractBearerToken(req);
    if (!token || !isLocalhostRequest(req) || !isTlsRequest(req)) {
        return res.status(401).json({
            success: false,
            message: 'Local admin session required.'
        });
    }
    const { validateAdminSession } = require('../services/local-admin.service');
    if (!validateAdminSession(token).valid) {
        return res.status(401).json({
            success: false,
            message: 'Local admin session is invalid or expired.'
        });
    }
    req.localAdmin = true;
    req.accessToken = token;
    return next();
}

/**
 * POST /pair (mint a pairing QR). Always loopback-only (requireLocalhost runs
 * first). In HTTPS mode it additionally needs a Desktop UI admin session, so
 * other local programs cannot silently create pairing codes.
 */
function requireLocalAdminOverTls(req, res, next) {
    if (!isTlsRequest(req)) {
        return next();
    }
    return requireLocalAdmin(req, res, next);
}

module.exports = {
    authenticateRequest,
    requireLocalAdminOverTls,
    authenticateLocalOrBearer,
    authenticateLocalAdminOrBearer,
    requireLocalAdmin,
    requireLocalhost,
    requireTls,
    isLocalhostRequest,
    isTlsRequest
};
