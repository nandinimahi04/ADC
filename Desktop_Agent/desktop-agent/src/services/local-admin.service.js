'use strict';

/*
 * Local admin sessions for the Desktop UI.
 *
 * The Desktop UI runs in a browser on the laptop itself. It cannot hold a
 * paired-phone token, so it authenticates with a separate, short-lived
 * "local admin" session:
 *
 *   1. The agent creates a random single-use launch code and writes it,
 *      together with the HTTPS Desktop UI URL, to <dataDir>/desktop-ui-launch.json.
 *      The file is restricted to the current Windows user (owner-only ACL),
 *      so only the person signed in to this laptop (or an administrator)
 *      can read it. `npm run open-ui` opens the browser with it.
 *   2. The UI exchanges the code (loopback + TLS only) for a session token.
 *   3. The session token is sent as `Authorization: Bearer <token>` and is
 *      accepted only from loopback, only on routes that opt in.
 *
 * Everything is kept in memory: no SQLite tables or records are added or
 * changed. Restarting the agent ends every local admin session.
 * Only SHA-256 hashes of codes and tokens are held.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const LAUNCH_FILE_NAME = 'desktop-ui-launch.json';

const LAUNCH_CODE_TTL_MS = Number(process.env.ADC_UI_LAUNCH_CODE_TTL_MS) || 15 * 60 * 1000;
const LAUNCH_CODE_ROTATE_MS = Math.max(60 * 1000, LAUNCH_CODE_TTL_MS - 5 * 60 * 1000);
const SESSION_MAX_AGE_MS = Number(process.env.ADC_UI_SESSION_MAX_AGE_MS) || 8 * 60 * 60 * 1000;
const SESSION_IDLE_MS = Number(process.env.ADC_UI_SESSION_IDLE_MS) || 30 * 60 * 1000;
const MAX_SESSIONS = 5;

/** @type {{hash: string, expiresAt: number} | null} */
let activeLaunchCode = null;
/** @type {Map<string, {createdAt: number, expiresAt: number, lastActivityAt: number}>} */
const sessions = new Map();
let launchContext = null;
let rotationTimer = null;

function sha256(value) {
    return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function randomToken() {
    return crypto.randomBytes(32).toString('base64url');
}

function isWellFormedSecret(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function getLaunchFilePath(dataDirectory) {
    return path.join(path.resolve(dataDirectory), LAUNCH_FILE_NAME);
}

function restrictToOwner(filePath) {
    try {
        // Lazy require: dpapi.util pulls in PowerShell helpers only needed on Windows.
        const { restrictFileAclToOwner } = require('../utils/dpapi.util');
        restrictFileAclToOwner(filePath);
    } catch {
        // Best effort; the file is also created with mode 0600.
    }
}

function writeLaunchFile(code) {
    if (!launchContext) {
        return;
    }
    const { dataDirectory, origin } = launchContext;
    const filePath = getLaunchFilePath(dataDirectory);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });

    const payload = {
        // The code travels in the URL fragment, which browsers never send to servers or proxies.
        url: `${origin}/ui/#adc-launch=${code}`,
        expiresAt: new Date(activeLaunchCode.expiresAt).toISOString(),
        note: 'Single-use Desktop UI launch link. Open with `npm run open-ui`. Do not share.'
    };

    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
    restrictToOwner(tmpPath);
    fs.renameSync(tmpPath, filePath);
    restrictToOwner(filePath);
}

/**
 * Creates a new single-use launch code (invalidating the previous one) and
 * rewrites the launch file. Returns the raw code (for tests / callers that
 * need it directly); it is never logged.
 */
function rotateLaunchCode() {
    const code = randomToken();
    activeLaunchCode = {
        hash: sha256(code),
        expiresAt: Date.now() + LAUNCH_CODE_TTL_MS
    };
    writeLaunchFile(code);
    return code;
}

/**
 * Enables Desktop UI launch codes. Only call this when the agent is serving
 * HTTPS: the launch URL always uses the HTTPS origin.
 */
function initializeLocalAdmin({ dataDirectory, origin }) {
    if (!dataDirectory || !/^https:\/\//.test(String(origin || ''))) {
        throw new Error('Local admin sessions require an HTTPS origin.');
    }
    launchContext = { dataDirectory, origin };
    rotateLaunchCode();

    if (rotationTimer) {
        clearInterval(rotationTimer);
    }
    rotationTimer = setInterval(rotateLaunchCode, LAUNCH_CODE_ROTATE_MS);
    if (typeof rotationTimer.unref === 'function') {
        rotationTimer.unref();
    }
}

function pruneSessions(now = Date.now()) {
    for (const [hash, session] of sessions.entries()) {
        if (now >= session.expiresAt || now - session.lastActivityAt >= SESSION_IDLE_MS) {
            sessions.delete(hash);
        }
    }
}

/**
 * Exchanges a launch code for a local admin session token.
 * The code is consumed on success and a fresh code is issued.
 */
function exchangeLaunchCode(code) {
    const now = Date.now();

    if (!isWellFormedSecret(code) || !activeLaunchCode) {
        return { valid: false, message: 'Invalid or expired launch code.' };
    }

    const expected = Buffer.from(activeLaunchCode.hash, 'hex');
    const actual = Buffer.from(sha256(code), 'hex');
    const matches = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

    if (!matches || now >= activeLaunchCode.expiresAt) {
        return { valid: false, message: 'Invalid or expired launch code.' };
    }

    // Single use: consume and rotate immediately.
    activeLaunchCode = null;
    if (launchContext) {
        rotateLaunchCode();
    }

    pruneSessions(now);
    while (sessions.size >= MAX_SESSIONS) {
        const oldestKey = sessions.keys().next().value;
        sessions.delete(oldestKey);
    }

    const token = randomToken();
    const session = {
        createdAt: now,
        expiresAt: now + SESSION_MAX_AGE_MS,
        lastActivityAt: now
    };
    sessions.set(sha256(token), session);

    return {
        valid: true,
        token,
        expiresAt: new Date(session.expiresAt).toISOString(),
        idleTimeoutMs: SESSION_IDLE_MS
    };
}

function validateAdminSession(token) {
    if (!isWellFormedSecret(token)) {
        return { valid: false };
    }
    const now = Date.now();
    const key = sha256(token);
    const session = sessions.get(key);
    if (!session) {
        return { valid: false };
    }
    if (now >= session.expiresAt || now - session.lastActivityAt >= SESSION_IDLE_MS) {
        sessions.delete(key);
        return { valid: false };
    }
    session.lastActivityAt = now;
    return {
        valid: true,
        expiresAt: new Date(session.expiresAt).toISOString()
    };
}

function revokeAdminSession(token) {
    if (typeof token !== 'string') {
        return false;
    }
    return sessions.delete(sha256(token));
}

/** Test helper: drops all sessions, launch codes and timers. */
function resetLocalAdmin() {
    sessions.clear();
    activeLaunchCode = null;
    launchContext = null;
    if (rotationTimer) {
        clearInterval(rotationTimer);
        rotationTimer = null;
    }
}

module.exports = {
    LAUNCH_FILE_NAME,
    getLaunchFilePath,
    initializeLocalAdmin,
    rotateLaunchCode,
    exchangeLaunchCode,
    validateAdminSession,
    revokeAdminSession,
    resetLocalAdmin
};
