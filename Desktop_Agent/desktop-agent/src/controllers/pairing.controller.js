const {
    generatePairingData,
    verifyPairing,
    getPairingStatus,
    unpairDevice
} = require('../services/pairing.service');
const {
    rotateAuthenticationSession
} = require('../services/auth.service');
const { getObjectBody } = require('../utils/http.util');
const { safeLogError } = require('../utils/logger.util');

async function generatePairingQR(req, res) {
    try {
        const result = await generatePairingData();

        return res.status(200).json({
            success: true,
            message: 'QR pairing code generated successfully',
            data: result
        });
    } catch (error) {
        safeLogError('QR Pairing Generation Error:', error);

        return res.status(500).json({
            success: false,
            message: 'Failed to generate QR pairing code'
        });
    }
}

function verifyDevicePairing(req, res) {
    try {
        const clientIp = req.socket?.remoteAddress || req.ip || 'local';
        const result = verifyPairing(getObjectBody(req), clientIp);

        if (result.retryAfterSeconds) {
            res.setHeader('Retry-After', String(result.retryAfterSeconds));
        }

        return res.status(result.statusCode).json({
            success: result.success,
            message: result.message,
            ...(result.data && {
                data: result.data
            })
        });
    } catch (error) {
        safeLogError('Pairing Verification Error:', error);

        return res.status(500).json({
            success: false,
            message: 'Failed to verify device pairing'
        });
    }
}

function refreshSessionToken(req, res) {
    try {
        const result = rotateAuthenticationSession(req.accessToken);
        if (!result.success) {
            return res.status(401).json({
                success: false,
                message: result.message || 'Unable to rotate access token'
            });
        }

        return res.status(200).json({
            success: true,
            message: 'Access token rotated successfully',
            data: {
                authentication: result.authentication
            }
        });
    } catch (error) {
        safeLogError('Token Refresh Error:', error);

        return res.status(500).json({
            success: false,
            message: 'Failed to rotate access token'
        });
    }
}

function getStatus(req, res) {
    try {
        const status = getPairingStatus(req.device?.deviceId);

        return res.status(200).json({
            success: true,
            data: status
        });
    } catch (error) {
        safeLogError('Pairing Status Error:', error);

        return res.status(500).json({
            success: false,
            message: 'Failed to retrieve pairing status'
        });
    }
}

function unpair(req, res) {
    try {
        const result = unpairDevice(req.device?.deviceId);

        return res.status(200).json(result);
    } catch (error) {
        safeLogError('Unpair Error:', error);

        return res.status(500).json({
            success: false,
            message: 'Failed to unpair device'
        });
    }
}

module.exports = {
    generatePairingQR,
    verifyDevicePairing,
    refreshSessionToken,
    getStatus,
    unpair
};
