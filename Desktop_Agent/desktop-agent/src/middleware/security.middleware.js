const {
    normalizeIp,
    isLoopbackIp,
    isPrivateLanIp
} = require('../utils/network.util');

function hasProxyForwardingHeaders(req) {
    return Boolean(
        req.headers['x-forwarded-for'] ||
        req.headers['forwarded'] ||
        req.headers['x-real-ip']
    );
}

/**
 * Restricts Desktop Agent access to local loopback and private LAN clients by default.
 * External access is blocked unless ADC_ALLOW_EXTERNAL=true is explicitly set.
 */
function lanOnlyGuard(req, res, next) {
    if (process.env.ADC_ALLOW_EXTERNAL === 'true') {
        return next();
    }

    if (hasProxyForwardingHeaders(req)) {
        return res.status(403).json({
            success: false,
            message: 'Proxy-forwarded requests are not permitted in LAN-only mode.'
        });
    }

    const clientIp = normalizeIp(req.socket?.remoteAddress || req.ip || '');

    if (!isPrivateLanIp(clientIp)) {
        return res.status(403).json({
            success: false,
            message: 'Access restricted to local network (LAN) devices only.'
        });
    }

    return next();
}

function securityHeaders(req, res, next) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    res.setHeader('X-DNS-Prefetch-Control', 'off');

    // Only emit HSTS on an actual TLS-encrypted connection; never over plain HTTP.
    if (req.secure || req.socket?.encrypted) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    return next();
}

function isAllowedCorsOrigin(origin) {
    if (!origin) {
        return true;
    }

    if (origin === 'capacitor://localhost' || origin === 'ionic://localhost') {
        return true;
    }

    try {
        const parsed = new URL(origin);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return false;
        }
        const host = parsed.hostname;
        if (host === 'localhost' || isLoopbackIp(host) || isPrivateLanIp(host)) {
            return true;
        }
    } catch {
        return false;
    }

    return false;
}

function corsOriginValidator(origin, callback) {
    if (isAllowedCorsOrigin(origin)) {
        return callback(null, true);
    }
    return callback(null, false);
}

/**
 * Rejects dangerous prototype-pollution keys in parsed JSON bodies.
 */
function sanitizeRequestBody(req, res, next) {
    const seen = new Set();

    function hasDangerousKeys(obj) {
        if (!obj || typeof obj !== 'object') {
            return false;
        }
        if (seen.has(obj)) {
            return false;
        }
        seen.add(obj);

        if (Array.isArray(obj)) {
            return obj.some(item => hasDangerousKeys(item));
        }

        for (const key of Object.keys(obj)) {
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
                return true;
            }
            if (hasDangerousKeys(obj[key])) {
                return true;
            }
        }
        return false;
    }

    if (hasDangerousKeys(req.body)) {
        return res.status(400).json({
            success: false,
            message: 'Invalid property name in request body.'
        });
    }

    return next();
}

module.exports = {
    lanOnlyGuard,
    securityHeaders,
    isAllowedCorsOrigin,
    corsOriginValidator,
    sanitizeRequestBody
};
