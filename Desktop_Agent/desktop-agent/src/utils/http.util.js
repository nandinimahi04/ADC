class HttpError extends Error {
    constructor(statusCode, message) {
        super(message);
        this.name = 'HttpError';
        this.statusCode = statusCode;
    }
}

function getObjectBody(req) {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return {};
    }
    return req.body;
}

function requireNonEmptyString(value, fieldName, maxLength = 512) {
    if (typeof value !== 'string') {
        throw new HttpError(400, `${fieldName} must be a string.`);
    }

    const trimmed = value.trim();
    if (!trimmed) {
        throw new HttpError(400, `${fieldName} is required.`);
    }

    if (trimmed.length > maxLength) {
        throw new HttpError(
            400,
            `${fieldName} must not exceed ${maxLength} characters.`
        );
    }

    return trimmed;
}

function sendError(res, error, fallbackMessage = 'Internal server error', defaultStatus = 500) {
    const statusCode =
        (error && Number.isInteger(error.statusCode) && error.statusCode) ||
        defaultStatus;

    return res.status(statusCode).json({
        success: false,
        message: (error && error.message) || fallbackMessage
    });
}

module.exports = {
    HttpError,
    getObjectBody,
    requireNonEmptyString,
    sendError
};
