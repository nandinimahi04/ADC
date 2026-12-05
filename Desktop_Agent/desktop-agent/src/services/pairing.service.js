const crypto = require('crypto');
const QRCode = require('qrcode');

const {
    createAuthenticationSession,
    getAuthenticatedDevice,
    revokeAuthentication
} = require('./auth.service');

const {
    getDeviceIdentity
} = require('../config/device.config');

const {
    getLocalIPAddress,
    normalizeIp
} = require('../utils/network.util');

const {
    resolveTlsConfiguration
} = require('../utils/tls.util');

const {
    savePairedDevice,
    touchPairedDevice,
    getPairingAttempt,
    recordFailedPairingAttempt,
    resetPairingAttempts
} = require('./database.service');

const PORT = Number(process.env.PORT) || 5000;
const PAIRING_TOKEN_TTL = 5 * 60 * 1000; // 5 minutes
const MAX_USED_TOKEN_HISTORY = 100;
const MAX_FAILED_PAIRING_ATTEMPTS = Number(process.env.ADC_PAIRING_MAX_FAILURES) || 5;
const PAIRING_LOCKOUT_MS = Number(process.env.ADC_PAIRING_LOCKOUT_MS) || (15 * 60 * 1000);

let activePairing = null;
const usedPairingTokens = new Set();

function safeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') {
        return false;
    }
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length || bufA.length === 0) {
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
}

function isPairingExpired(pairing) {
    if (!pairing || !pairing.expiresAt) {
        return true;
    }
    const expiryTime = new Date(pairing.expiresAt).getTime();
    return Number.isNaN(expiryTime) || Date.now() >= expiryTime;
}

function rememberUsedToken(token) {
    if (!token) {
        return;
    }
    usedPairingTokens.add(token);
    if (usedPairingTokens.size > MAX_USED_TOKEN_HISTORY) {
        const oldest = usedPairingTokens.values().next().value;
        usedPairingTokens.delete(oldest);
    }
}

/**
 * The 6-digit PIN is off by default: scanning the QR code is enough to pair.
 * The QR code still carries a single-use 24-byte token that expires after 5 minutes,
 * and failed attempts still count towards the lockout.
 * Set ADC_PAIRING_REQUIRE_PIN=true to also require the PIN shown on the desktop.
 */
function isPairingPinRequired() {
    return process.env.ADC_PAIRING_REQUIRE_PIN === 'true';
}

async function generatePairingData() {
    const pinRequired = isPairingPinRequired();
    const identity = getDeviceIdentity();
    const ipAddress = getLocalIPAddress();
    const tlsConfig = resolveTlsConfiguration();
    const pairingToken = crypto.randomBytes(24).toString('hex');
    const pairingPin = pinRequired ? String(crypto.randomInt(100000, 1000000)) : '';
    const timestamp = new Date().toISOString();
    const expiresAt = new Date(Date.now() + PAIRING_TOKEN_TTL).toISOString();

    const pairingData = {
        type: 'AI_DESKTOP_CONTROLLER',
        deviceName: identity.deviceName,
        deviceId: identity.deviceId,
        ipAddress,
        port: PORT,
        protocol: tlsConfig.protocol,
        certFingerprint: tlsConfig.fingerprint || null,
        pairingToken,
        ...(pinRequired ? { pinRequired: true } : {}),
        timestamp,
        expiresAt
    };

    const qrImage = await QRCode.toDataURL(
        JSON.stringify(pairingData),
        {
            errorCorrectionLevel: 'H',
            margin: 2,
            width: 320
        }
    );

    activePairing = {
        deviceId: identity.deviceId,
        pairingToken,
        pairingPin,
        createdAt: timestamp,
        expiresAt,
        used: false
    };

    return {
        pairingData,
        ...(pinRequired ? { pairingPin } : {}),
        qrImage
    };
}

function verifyPairing(request, rawClientIp = 'local') {
    const clientIp = normalizeIp(rawClientIp) || 'local';
    const attemptState = getPairingAttempt(clientIp);
    const nowMs = Date.now();

    if (attemptState && attemptState.lockedUntil) {
        const lockMs = new Date(attemptState.lockedUntil).getTime();
        if (!Number.isNaN(lockMs) && lockMs > nowMs) {
            const retryAfterSeconds = Math.max(Math.ceil((lockMs - nowMs) / 1000), 1);
            return {
                success: false,
                statusCode: 429,
                retryAfterSeconds,
                message: 'Too many failed pairing attempts. Pairing temporarily locked.'
            };
        }
    }

    if (!request || typeof request !== 'object' || Array.isArray(request)) {
        return {
            success: false,
            statusCode: 400,
            message: 'Invalid pairing request body'
        };
    }

    const rawDeviceId = request.deviceId;
    const rawPairingToken = request.pairingToken;
    const rawPairingPin = request.pairingPin;
    const rawDeviceName = request.deviceName;
    const requirePin = isPairingPinRequired();

    if (typeof rawDeviceId !== 'string' || typeof rawPairingToken !== 'string') {
        return {
            success: false,
            statusCode: 400,
            message: 'deviceId and pairingToken must be non-empty strings'
        };
    }

    const deviceId = rawDeviceId.trim();
    const pairingToken = rawPairingToken.trim();
    const pairingPin = typeof rawPairingPin === 'string' ? rawPairingPin.trim() : '';

    if (!deviceId || !pairingToken) {
        return {
            success: false,
            statusCode: 400,
            message: 'deviceId and pairingToken are required'
        };
    }

    if (requirePin && !/^\d{6}$/.test(pairingPin)) {
        recordFailedPairingAttempt(clientIp, {
            maxAttempts: MAX_FAILED_PAIRING_ATTEMPTS,
            lockoutMs: PAIRING_LOCKOUT_MS,
            nowMs
        });
        return {
            success: false,
            statusCode: 401,
            message: 'Valid 6-digit pairing PIN is required'
        };
    }

    if (rawDeviceName !== undefined && typeof rawDeviceName !== 'string') {
        return {
            success: false,
            statusCode: 400,
            message: 'deviceName must be a string'
        };
    }

    const deviceName = (rawDeviceName ? rawDeviceName.trim() : '').slice(0, 100) || 'Android Device';

    const recordFailure = (statusCode, message) => {
        const updated = recordFailedPairingAttempt(clientIp, {
            maxAttempts: MAX_FAILED_PAIRING_ATTEMPTS,
            lockoutMs: PAIRING_LOCKOUT_MS,
            nowMs
        });
        if (updated && updated.lockedUntil) {
            const lockMs = new Date(updated.lockedUntil).getTime();
            if (!Number.isNaN(lockMs) && lockMs > nowMs) {
                return {
                    success: false,
                    statusCode: 429,
                    retryAfterSeconds: Math.max(Math.ceil((lockMs - nowMs) / 1000), 1),
                    message: 'Too many failed pairing attempts. Pairing temporarily locked.'
                };
            }
        }
        return { success: false, statusCode, message };
    };

    if (usedPairingTokens.has(pairingToken)) {
        return recordFailure(401, 'Pairing token has already been used');
    }

    if (!activePairing) {
        return recordFailure(400, 'No active pairing request exists');
    }

    if (activePairing.used) {
        return recordFailure(401, 'Pairing token has already been used');
    }

    if (isPairingExpired(activePairing)) {
        activePairing = null;
        return recordFailure(401, 'Pairing token has expired');
    }

    if (!safeEqual(deviceId, activePairing.deviceId)) {
        return recordFailure(401, 'Invalid device ID');
    }

    if (!safeEqual(pairingToken, activePairing.pairingToken)) {
        return recordFailure(401, 'Invalid pairing token');
    }

    if (requirePin && !safeEqual(pairingPin, activePairing.pairingPin)) {
        return recordFailure(401, 'Invalid pairing PIN');
    }

    activePairing.used = true;
    rememberUsedToken(pairingToken);
    resetPairingAttempts(clientIp);

    const pairedDevice = {
        deviceId,
        deviceName,
        pairedAt: new Date().toISOString()
    };

    savePairedDevice(pairedDevice);

    const authentication = createAuthenticationSession(pairedDevice);

    return {
        success: true,
        statusCode: 200,
        message: 'Device paired and authenticated successfully',
        data: {
            status: 'paired',
            device: pairedDevice,
            authentication
        }
    };
}

function getPairingStatus(deviceId) {
    if (activePairing && (activePairing.used || isPairingExpired(activePairing))) {
        if (!activePairing.used) {
            activePairing = null;
        }
    }

    const authenticated = getAuthenticatedDevice(deviceId);
    const storedDevice = authenticated ? touchPairedDevice(authenticated.deviceId) : null;

    const hasPendingPairing = Boolean(
        activePairing && !activePairing.used && !isPairingExpired(activePairing)
    );

    if (!storedDevice || !authenticated) {
        return {
            status: hasPendingPairing ? 'waiting' : 'unpaired',
            paired: false,
            authenticated: false,
            device: null,
            expiresAt: hasPendingPairing ? activePairing.expiresAt : null
        };
    }

    return {
        status: 'paired',
        paired: true,
        authenticated: true,
        device: {
            deviceId: storedDevice.deviceId,
            deviceName: storedDevice.deviceName,
            pairedAt: storedDevice.pairedAt,
            lastSeenAt: storedDevice.lastSeenAt,
            status: storedDevice.status
        },
        expiresAt: authenticated.expiresAt
    };
}

function unpairDevice(deviceId) {
    revokeAuthentication(deviceId);
    activePairing = null;

    return {
        success: true,
        message: 'Device unpaired successfully'
    };
}

module.exports = {
    PAIRING_TOKEN_TTL,
    MAX_FAILED_PAIRING_ATTEMPTS,
    PAIRING_LOCKOUT_MS,
    generatePairingData,
    verifyPairing,
    getPairingStatus,
    unpairDevice
};
