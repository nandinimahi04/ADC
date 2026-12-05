const crypto = require('crypto');

const {
    dataDirectory,
    saveAuthSession,
    getAuthSession,
    getAuthSessionByTokenHash,
    touchAuthSessionActivity,
    removeAuthSession,
    removePairedDevice,
    getPairedDeviceById,
    getPairedDevice
} = require('./database.service');

const {
    getOrCreateMasterKey
} = require('../utils/dpapi.util');

const ACCESS_TOKEN_TTL = Number(process.env.ADC_ACCESS_TOKEN_TTL_MS) || (24 * 60 * 60 * 1000);
const IDLE_TIMEOUT_MS = Number(process.env.ADC_IDLE_TIMEOUT_MS) || (2 * 60 * 60 * 1000);

const expiryTimers = new Map();

function generateAccessToken() {
    return crypto.randomBytes(32).toString('hex');
}

function hashToken(rawToken) {
    const masterKey = getOrCreateMasterKey(dataDirectory);
    return crypto
        .createHmac('sha256', masterKey)
        .update(String(rawToken), 'utf8')
        .digest('hex');
}

function hashesMatch(hashA, hashB) {
    if (typeof hashA !== 'string' || typeof hashB !== 'string') {
        return false;
    }

    const bufA = Buffer.from(hashA, 'utf8');
    const bufB = Buffer.from(hashB, 'utf8');

    if (bufA.length !== bufB.length || bufA.length === 0) {
        return false;
    }

    return crypto.timingSafeEqual(bufA, bufB);
}

function isExpired(expiresAtIso) {
    const expiresAt = new Date(expiresAtIso).getTime();
    return Number.isNaN(expiresAt) || Date.now() >= expiresAt;
}

function isIdleExpired(lastActivityIso) {
    if (!IDLE_TIMEOUT_MS || IDLE_TIMEOUT_MS <= 0) {
        return false;
    }
    const lastMs = new Date(lastActivityIso).getTime();
    return Number.isNaN(lastMs) || (Date.now() - lastMs) >= IDLE_TIMEOUT_MS;
}

function clearExpiryTimer(deviceId) {
    if (deviceId) {
        const timer = expiryTimers.get(deviceId);
        if (timer) {
            clearTimeout(timer);
            expiryTimers.delete(deviceId);
        }
        return;
    }

    for (const timer of expiryTimers.values()) {
        clearTimeout(timer);
    }
    expiryTimers.clear();
}

function scheduleSessionExpiry(sessionId, deviceId, deviceName, ttlMs = ACCESS_TOKEN_TTL) {
    clearExpiryTimer(deviceId);

    const timer = setTimeout(() => {
        const currentSession = getAuthSession(deviceId);

        if (currentSession && currentSession.sessionId === sessionId) {
            if (isExpired(currentSession.expiresAt) || isIdleExpired(currentSession.lastActivityAt)) {
                revokeAuthentication(deviceId);
                console.log(
                    `Authentication expired. Device disconnected: ${deviceName}`
                );
            }
        }
    }, Math.min(ttlMs, 2147483647));

    if (typeof timer.unref === 'function') {
        timer.unref();
    }
    expiryTimers.set(deviceId, timer);
}

function createAuthenticationSession(device, tokenVersion = 1) {
    const accessToken = generateAccessToken();
    const tokenHash = hashToken(accessToken);
    const sessionId = crypto.randomUUID();
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + ACCESS_TOKEN_TTL);

    const session = {
        sessionId,
        tokenHash,
        tokenVersion,
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        issuedAt: issuedAt.toISOString(),
        lastActivityAt: issuedAt.toISOString(),
        expiresAt: expiresAt.toISOString()
    };

    saveAuthSession(session);
    scheduleSessionExpiry(sessionId, device.deviceId, device.deviceName, ACCESS_TOKEN_TTL);

    return {
        sessionId,
        tokenVersion,
        accessToken,
        tokenType: 'Bearer',
        expiresAt: session.expiresAt,
        idleTimeoutMs: IDLE_TIMEOUT_MS,
        device: {
            deviceId: session.deviceId,
            deviceName: session.deviceName
        }
    };
}

function validateAccessToken(token) {
    if (typeof token !== 'string' || !token.trim()) {
        return {
            valid: false,
            message: 'Access token is required'
        };
    }

    const normalizedToken = token.trim();
    const candidateHash = hashToken(normalizedToken);
    const session = getAuthSessionByTokenHash(candidateHash);

    if (!session || !hashesMatch(candidateHash, session.tokenHash)) {
        return {
            valid: false,
            message: 'Invalid access token'
        };
    }

    if (isExpired(session.expiresAt)) {
        revokeAuthentication(session.deviceId);
        return {
            valid: false,
            message: 'Access token has expired'
        };
    }

    if (isIdleExpired(session.lastActivityAt)) {
        revokeAuthentication(session.deviceId);
        return {
            valid: false,
            message: 'Access token session expired due to inactivity'
        };
    }

    const pairedDevice = getPairedDeviceById(session.deviceId) || getPairedDevice();
    if (!pairedDevice || pairedDevice.deviceId !== session.deviceId || pairedDevice.status !== 'connected') {
        revokeAuthentication(session.deviceId);
        return {
            valid: false,
            message: 'Device pairing has been revoked'
        };
    }

    touchAuthSessionActivity(session.sessionId, new Date(Date.now()).toISOString());

    return {
        valid: true,
        device: {
            sessionId: session.sessionId,
            deviceId: session.deviceId,
            deviceName: session.deviceName,
            tokenVersion: session.tokenVersion
        }
    };
}

function rotateAuthenticationSession(currentToken) {
    const validation = validateAccessToken(currentToken);
    if (!validation.valid) {
        return {
            success: false,
            message: validation.message
        };
    }

    const nextVersion = Number(validation.device.tokenVersion || 1) + 1;
    const rotated = createAuthenticationSession(
        {
            deviceId: validation.device.deviceId,
            deviceName: validation.device.deviceName
        },
        nextVersion
    );

    return {
        success: true,
        authentication: rotated
    };
}

function getAuthenticatedDevice(deviceId) {
    const session = getAuthSession(deviceId);

    if (!session) {
        return null;
    }

    if (isExpired(session.expiresAt) || isIdleExpired(session.lastActivityAt)) {
        revokeAuthentication(session.deviceId);
        return null;
    }

    const pairedDevice = getPairedDeviceById(session.deviceId);
    if (!pairedDevice || pairedDevice.status !== 'connected') {
        revokeAuthentication(session.deviceId);
        return null;
    }

    return {
        sessionId: session.sessionId,
        deviceId: session.deviceId,
        deviceName: session.deviceName,
        issuedAt: session.issuedAt,
        lastActivityAt: session.lastActivityAt,
        expiresAt: session.expiresAt,
        tokenVersion: session.tokenVersion
    };
}

function revokeAuthentication(deviceId) {
    clearExpiryTimer(deviceId);
    removeAuthSession(deviceId);
    removePairedDevice(deviceId);
}

function initializeAuthSession() {
    const session = getAuthSession();
    if (!session) {
        return null;
    }

    if (isExpired(session.expiresAt) || isIdleExpired(session.lastActivityAt)) {
        revokeAuthentication(session.deviceId);
        return null;
    }

    const pairedDevice = getPairedDeviceById(session.deviceId);
    if (!pairedDevice || pairedDevice.status !== 'connected') {
        revokeAuthentication(session.deviceId);
        return null;
    }

    const remainingMs = Math.max(
        new Date(session.expiresAt).getTime() - Date.now(),
        1000
    );
    scheduleSessionExpiry(session.sessionId, session.deviceId, session.deviceName, remainingMs);

    return {
        sessionId: session.sessionId,
        deviceId: session.deviceId,
        deviceName: session.deviceName,
        expiresAt: session.expiresAt
    };
}

module.exports = {
    ACCESS_TOKEN_TTL,
    IDLE_TIMEOUT_MS,
    hashToken,
    createAuthenticationSession,
    validateAccessToken,
    rotateAuthenticationSession,
    getAuthenticatedDevice,
    revokeAuthentication,
    initializeAuthSession
};
