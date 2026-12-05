function redactSensitive(value) {
    if (value === null || value === undefined) {
        return '';
    }

    let text = typeof value === 'object' ? (() => {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    })() : String(value);

    // Redact PEM private keys / certificates blocks
    text = text.replace(
        /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi,
        '[REDACTED_PRIVATE_KEY]'
    );

    // Redact Bearer / Basic authorization headers
    text = text.replace(/(?:Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, '[REDACTED_AUTH]');

    // Redact Cookie / Set-Cookie headers or cookie pairs
    text = text.replace(
        /((?:set-cookie|cookie|x-adc-confirm-token)\s*[:=]\s*)[^\r\n;]+/gi,
        '$1[REDACTED]'
    );

    // Redact key=value or "key":"value" patterns for tokens/secrets/passwords/PINs
    text = text.replace(
        /((?:access_?token|refresh_?token|pairing_?token|confirm(?:ation)?_?token|pairing_?pin|authorization|password|passwd|pin|secret|api_?key|private_?key|token_?hash|token)\s*[:=]\s*["']?)[^\s"',}]+/gi,
        '$1[REDACTED]'
    );

    // Redact long hex strings (e.g., 32+ char tokens/hashes) and JWTs
    text = text.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_JWT]');
    text = text.replace(/\b[0-9a-f]{32,}\b/gi, '[REDACTED_HEX]');

    return text;
}

function safeLogInfo(prefix, ...parts) {
    const rendered = parts.map(p => redactSensitive(p)).join(' ');
    console.log(`${prefix} ${rendered}`.trim());
}

function safeLogError(prefix, error) {
    const message = error && error.message
        ? redactSensitive(error.message)
        : redactSensitive(error);

    console.error(`${prefix} ${message}`);
}

module.exports = {
    redactSensitive,
    safeLogInfo,
    safeLogError
};
