const { normalizeIp } = require('../utils/network.util');

const stores = new Set();
const MAX_BUCKETS_PER_LIMITER = 2000;

function createRateLimiter({
    windowMs = 60 * 1000,
    max = 100,
    message = 'Too many requests, please try again later.',
    keyPrefix = 'global'
} = {}) {
    const buckets = new Map();
    stores.add(buckets);

    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of buckets.entries()) {
            if (now >= entry.resetAt) {
                buckets.delete(key);
            }
        }
    }, Math.max(windowMs, 30000));

    if (typeof cleanupTimer.unref === 'function') {
        cleanupTimer.unref();
    }

    return function rateLimitMiddleware(req, res, next) {
        const ip = normalizeIp(req.socket?.remoteAddress || req.ip || 'unknown');
        const key = `${keyPrefix}:${ip}`;
        const now = Date.now();

        let entry = buckets.get(key);
        if (!entry || now >= entry.resetAt) {
            if (!entry && buckets.size >= MAX_BUCKETS_PER_LIMITER) {
                const oldestKey = buckets.keys().next().value;
                buckets.delete(oldestKey);
            }

            entry = {
                count: 0,
                resetAt: now + windowMs
            };
            buckets.set(key, entry);
        }

        entry.count++;

        const remaining = Math.max(max - entry.count, 0);
        const retryAfterSeconds = Math.max(Math.ceil((entry.resetAt - now) / 1000), 1);

        res.setHeader('X-RateLimit-Limit', String(max));
        res.setHeader('X-RateLimit-Remaining', String(remaining));
        res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

        if (entry.count > max) {
            res.setHeader('Retry-After', String(retryAfterSeconds));
            return res.status(429).json({
                success: false,
                message
            });
        }

        return next();
    };
}

function resetAllRateLimiters() {
    for (const store of stores) {
        store.clear();
    }
}

const generalLimiter = createRateLimiter({
    keyPrefix: 'general',
    windowMs: 60 * 1000,
    max: 600,
    message: 'Too many requests from this device. Please slow down.'
});

const pairingGenerateLimiter = createRateLimiter({
    keyPrefix: 'pair-generate',
    windowMs: 60 * 1000,
    max: 15,
    message: 'Too many QR pairing generation attempts. Please wait a minute.'
});

const pairingVerifyLimiter = createRateLimiter({
    keyPrefix: 'pair-verify',
    windowMs: 60 * 1000,
    max: 10,
    message: 'Too many pairing verification attempts. Please wait before retrying.'
});

const sensitiveActionLimiter = createRateLimiter({
    keyPrefix: 'sensitive',
    windowMs: 60 * 1000,
    max: 120,
    message: 'Too many control requests. Please wait a moment.'
});

const inputActionLimiter = createRateLimiter({
    keyPrefix: 'input',
    windowMs: 60 * 1000,
    max: 1800,
    message: 'Input rate limit exceeded. Please slow down.'
});

const authRefreshLimiter = createRateLimiter({
    keyPrefix: 'auth-refresh',
    windowMs: 60 * 1000,
    max: 20,
    message: 'Too many token refresh requests. Please wait a moment.'
});

module.exports = {
    createRateLimiter,
    resetAllRateLimiters,
    generalLimiter,
    pairingGenerateLimiter,
    pairingVerifyLimiter,
    sensitiveActionLimiter,
    inputActionLimiter,
    authRefreshLimiter
};
