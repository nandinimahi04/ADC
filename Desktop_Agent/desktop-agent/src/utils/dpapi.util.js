const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const { safeLogError } = require('./logger.util');

const DPAPI_PREFIX = 'dpapi:v1:';
const FALLBACK_PREFIX = 'local:v1:';

const cachedMasterKeys = new Map();

function runDpapiPowerShell(script, envVars) {
    return execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 8000,
            env: {
                ...process.env,
                ...envVars
            }
        }
    ).trim();
}

/**
 * Protects a UTF-8 secret using Windows DPAPI (CurrentUser scope).
 * Secret material is passed via environment variable, never CLI arguments.
 */
function protectSecret(plaintext) {
    if (typeof plaintext !== 'string' || !plaintext) {
        throw new Error('Plaintext secret must be a non-empty string.');
    }

    if (process.platform !== 'win32') {
        return `${FALLBACK_PREFIX}${Buffer.from(plaintext, 'utf8').toString('base64')}`;
    }

    const b64Plain = Buffer.from(plaintext, 'utf8').toString('base64');
    const script =
        'Add-Type -AssemblyName System.Security; ' +
        '$bytes = [Convert]::FromBase64String($env:ADC_DPAPI_INPUT); ' +
        '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
        'Write-Output ([Convert]::ToBase64String($enc))';

    const encryptedB64 = runDpapiPowerShell(script, { ADC_DPAPI_INPUT: b64Plain });
    if (!encryptedB64) {
        throw new Error('DPAPI protection returned empty ciphertext.');
    }

    return `${DPAPI_PREFIX}${encryptedB64}`;
}

/**
 * Unprotects a secret previously sealed by protectSecret().
 */
function unprotectSecret(sealed) {
    if (typeof sealed !== 'string' || !sealed.trim()) {
        throw new Error('Sealed secret must be a non-empty string.');
    }

    const trimmed = sealed.trim();

    if (trimmed.startsWith(DPAPI_PREFIX)) {
        if (process.platform !== 'win32') {
            throw new Error('DPAPI-sealed secret cannot be decrypted on non-Windows platforms.');
        }

        const payload = trimmed.slice(DPAPI_PREFIX.length);
        const script =
            'Add-Type -AssemblyName System.Security; ' +
            '$enc = [Convert]::FromBase64String($env:ADC_DPAPI_CIPHER); ' +
            '$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
            'Write-Output ([Convert]::ToBase64String($plain))';

        const plainB64 = runDpapiPowerShell(script, { ADC_DPAPI_CIPHER: payload });
        return Buffer.from(plainB64, 'base64').toString('utf8');
    }

    if (trimmed.startsWith(FALLBACK_PREFIX)) {
        if (process.platform === 'win32') {
            throw new Error('Insecure fallback secret format is rejected on Windows.');
        }
        return Buffer.from(trimmed.slice(FALLBACK_PREFIX.length), 'base64').toString('utf8');
    }

    throw new Error('Unrecognized secret envelope format.');
}

function restrictFileAclToOwner(filePath) {
    if (process.platform !== 'win32') {
        return;
    }
    const username = process.env.USERNAME;
    const domain = process.env.USERDOMAIN;
    const principal = domain && username ? `${domain}\\${username}` : username;
    if (!principal) {
        return;
    }
    try {
        execFileSync(
            'icacls.exe',
            [filePath, '/inheritance:r', '/grant:r', `${principal}:F`, 'SYSTEM:F'],
            { windowsHide: true, timeout: 4000, stdio: 'ignore' }
        );
    } catch {
        // Best-effort ACL tightening; DPAPI CurrentUser encryption still protects secret bytes.
    }
}

/**
 * Returns a persistent 32-byte installation master key used to HMAC-hash tokens
 * and confirmation challenges. Stored DPAPI-encrypted on Windows.
 */
function getOrCreateMasterKey(dataDirectory) {
    const resolvedDir = path.resolve(dataDirectory);
    if (cachedMasterKeys.has(resolvedDir)) {
        return cachedMasterKeys.get(resolvedDir);
    }

    fs.mkdirSync(resolvedDir, { recursive: true });
    const keyFile = path.join(resolvedDir, 'adc-master.dpapi');

    if (fs.existsSync(keyFile)) {
        try {
            const sealed = fs.readFileSync(keyFile, 'utf8');
            const hexKey = unprotectSecret(sealed).trim();
            if (/^[0-9a-f]{64}$/i.test(hexKey)) {
                const keyBuf = Buffer.from(hexKey, 'hex');
                cachedMasterKeys.set(resolvedDir, keyBuf);
                return keyBuf;
            }
        } catch (error) {
            safeLogError('[DPAPI] Failed to unprotect master key; rotating key:', error);
        }
    }

    const newKeyBuf = crypto.randomBytes(32);
    const sealed = protectSecret(newKeyBuf.toString('hex'));

    fs.writeFileSync(keyFile, sealed, { mode: 0o600 });
    restrictFileAclToOwner(keyFile);
    cachedMasterKeys.set(resolvedDir, newKeyBuf);
    return newKeyBuf;
}

function clearMasterKeyCache() {
    cachedMasterKeys.clear();
}

module.exports = {
    DPAPI_PREFIX,
    protectSecret,
    unprotectSecret,
    getOrCreateMasterKey,
    clearMasterKeyCache,
    restrictFileAclToOwner
};
