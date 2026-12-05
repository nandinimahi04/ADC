const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function getCertFingerprintSha256(certPemOrDer) {
    const x509 = new crypto.X509Certificate(certPemOrDer);
    return x509.fingerprint256;
}

function resolveTlsConfiguration({ enforceProductionTls = false } = {}) {
    const defaultCert = path.join(__dirname, '../../data/tls/server.crt');
    const defaultKey = path.join(__dirname, '../../data/tls/server.key');

    const certPath = process.env.ADC_TLS_CERT_PATH || (fs.existsSync(defaultCert) ? defaultCert : '');
    const keyPath = process.env.ADC_TLS_KEY_PATH || (fs.existsSync(defaultKey) ? defaultKey : '');
    const isProduction = process.env.NODE_ENV === 'production';
    const requireTls = process.env.ADC_REQUIRE_TLS === 'true' || (enforceProductionTls && isProduction);
    const allowInsecureHttp = process.env.ADC_ALLOW_INSECURE_HTTP === 'true';

    if (!certPath && !keyPath) {
        if (requireTls && !allowInsecureHttp) {
            throw new Error(
                'TLS certificate and key are required in production (NODE_ENV=production or ADC_REQUIRE_TLS=true). ' +
                'Configure ADC_TLS_CERT_PATH and ADC_TLS_KEY_PATH or place server.crt/server.key in data/tls/.'
            );
        }

        return {
            enabled: false,
            encrypted: false,
            protocol: 'http',
            fingerprint: null,
            reason: 'No TLS certificate/key configured; running unencrypted HTTP over local LAN.'
        };
    }

    if (!certPath || !keyPath) {
        throw new Error('Both ADC_TLS_CERT_PATH and ADC_TLS_KEY_PATH are required for HTTPS.');
    }

    if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
        throw new Error('Configured TLS certificate or key file does not exist.');
    }

    const cert = fs.readFileSync(certPath);
    const key = fs.readFileSync(keyPath);
    const fingerprint = getCertFingerprintSha256(cert);

    return {
        enabled: true,
        encrypted: true,
        protocol: 'https',
        fingerprint,
        options: {
            cert,
            key,
            minVersion: 'TLSv1.2'
        }
    };
}

module.exports = {
    getCertFingerprintSha256,
    resolveTlsConfiguration
};
