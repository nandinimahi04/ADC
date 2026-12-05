const {
    issueConfirmationChallenge
} = require('../services/confirmation.service');

const {
    getObjectBody,
    requireNonEmptyString,
    sendError
} = require('../utils/http.util');

function createChallenge(req, res) {
    try {
        const body = getObjectBody(req);
        const operation = requireNonEmptyString(body.operation, 'operation', 64);
        const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args)
            ? body.args
            : {};

        const challenge = issueConfirmationChallenge({
            device: req.device,
            operation,
            args
        });

        return res.status(201).json({
            success: true,
            message: 'Confirmation challenge issued',
            data: challenge
        });
    } catch (error) {
        return sendError(res, error, 'Unable to issue confirmation challenge.', 400);
    }
}

module.exports = {
    createChallenge
};
