const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { redactSensitive, safeLogError } = require('../utils/logger.util');

const dataDirectory = process.env.ADC_DATA_DIR
    ? path.resolve(process.env.ADC_DATA_DIR)
    : path.join(__dirname, '../../data');
const databasePath = path.join(dataDirectory, 'adc.sqlite');

const CURRENT_SCHEMA_VERSION = 2;

let db = null;

function getDatabase() {
    if (db) {
        return db;
    }
    return initializeDatabase();
}

function getTableColumns(connection, tableName) {
    try {
        return connection
            .prepare(`PRAGMA table_info(${tableName})`)
            .all()
            .map(col => col.name);
    } catch {
        return [];
    }
}

function runMigrations(connection) {
    const versionRow = connection.prepare('PRAGMA user_version').get();
    const currentVersion = Number(versionRow?.user_version || 0);

    connection.exec(`
        CREATE TABLE IF NOT EXISTS paired_devices (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id TEXT NOT NULL UNIQUE,
            device_name TEXT NOT NULL,
            paired_at TEXT NOT NULL,
            last_seen_at TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'connected',
            permissions_json TEXT DEFAULT '{"role":"controller"}'
        );

        CREATE TABLE IF NOT EXISTS command_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            command_type TEXT NOT NULL,
            command TEXT NOT NULL,
            status TEXT NOT NULL,
            message TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT
        );

        CREATE TABLE IF NOT EXISTS pairing_attempts (
            ip TEXT PRIMARY KEY,
            failed_count INTEGER NOT NULL DEFAULT 0,
            first_failed_at TEXT,
            locked_until TEXT,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS confirmation_challenges (
            challenge_id TEXT PRIMARY KEY,
            token_hash TEXT NOT NULL UNIQUE,
            session_id TEXT NOT NULL,
            device_id TEXT NOT NULL,
            operation TEXT NOT NULL,
            args_hash TEXT NOT NULL,
            risk_level TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            used_at TEXT,
            created_at TEXT NOT NULL
        );
    `);

    const pairedCols = getTableColumns(connection, 'paired_devices');
    if (pairedCols.length > 0 && !pairedCols.includes('permissions_json')) {
        connection.exec(
            `ALTER TABLE paired_devices ADD COLUMN permissions_json TEXT DEFAULT '{"role":"controller"}';`
        );
    }

    const authCols = getTableColumns(connection, 'auth_sessions');
    const hasLegacyPlaintextAuth =
        authCols.length > 0 &&
        (authCols.includes('access_token') || !authCols.includes('token_hash'));

    if (hasLegacyPlaintextAuth) {
        // Security migration (v1 -> v2): purge all legacy plaintext access tokens and
        // disconnect legacy sessions so controllers must re-pair using hashed tokens.
        connection.exec('BEGIN IMMEDIATE');
        try {
            connection.exec('DROP TABLE IF EXISTS auth_sessions;');
            connection.exec(`
                CREATE TABLE auth_sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id TEXT NOT NULL UNIQUE,
                    token_hash TEXT NOT NULL UNIQUE,
                    token_version INTEGER NOT NULL DEFAULT 1,
                    device_id TEXT NOT NULL,
                    device_name TEXT NOT NULL,
                    issued_at TEXT NOT NULL,
                    last_activity_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    revoked_at TEXT
                );
            `);
            connection.prepare(`UPDATE paired_devices SET status = 'disconnected'`).run();
            connection.prepare(`
                INSERT INTO command_history (command_type, command, status, message, created_at)
                VALUES ('system', 'migration:v2', 'success', 'Purged legacy plaintext auth sessions; re-pairing required.', ?)
            `).run(new Date().toISOString());
            connection.exec('COMMIT');
        } catch (migrationError) {
            connection.exec('ROLLBACK');
            throw migrationError;
        }
    } else if (authCols.length === 0) {
        connection.exec(`
            CREATE TABLE IF NOT EXISTS auth_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL UNIQUE,
                token_hash TEXT NOT NULL UNIQUE,
                token_version INTEGER NOT NULL DEFAULT 1,
                device_id TEXT NOT NULL,
                device_name TEXT NOT NULL,
                issued_at TEXT NOT NULL,
                last_activity_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                revoked_at TEXT
            );
        `);
    }

    connection.exec(`
        CREATE INDEX IF NOT EXISTS idx_auth_sessions_token_hash ON auth_sessions (token_hash);
        CREATE INDEX IF NOT EXISTS idx_auth_sessions_device_id ON auth_sessions (device_id);
        CREATE INDEX IF NOT EXISTS idx_confirm_challenges_expires ON confirmation_challenges (expires_at);
    `);

    if (currentVersion < CURRENT_SCHEMA_VERSION) {
        connection.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
    }
}

function initializeDatabase() {
    if (db) {
        return db;
    }

    try {
        fs.mkdirSync(dataDirectory, { recursive: true });

        db = new DatabaseSync(databasePath);

        db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA foreign_keys = ON;
        `);

        runMigrations(db);

        return db;
    } catch (error) {
        db = null;
        safeLogError('[DATABASE] Initialization failed:', error);
        throw new Error(`Database initialization failed: ${error.message}`);
    }
}

function checkpointDatabase() {
    if (!db) {
        return;
    }
    try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch (error) {
        safeLogError('[DATABASE] WAL checkpoint failed:', error);
    }
}

function closeDatabase() {
    if (!db) {
        return;
    }
    try {
        checkpointDatabase();
        db.close();
    } catch (error) {
        safeLogError('[DATABASE] Close failed:', error);
    } finally {
        db = null;
    }
}

function checkDatabaseHealth() {
    try {
        const connection = getDatabase();
        const row = connection.prepare('SELECT 1 AS ok').get();
        return Boolean(row && row.ok === 1);
    } catch (error) {
        safeLogError('[DATABASE] Health check failed:', error);
        return false;
    }
}

// Initialize eagerly at startup so schema and pragmas are ready immediately.
initializeDatabase();

function savePairedDevice(device) {
    if (!device || !device.deviceId) {
        throw new Error('deviceId is required to save paired device.');
    }

    const connection = getDatabase();
    const now = new Date().toISOString();
    const deviceName = String(device.deviceName || 'Android Device').trim() || 'Android Device';

    connection.prepare(`
        INSERT INTO paired_devices
        (
            device_id,
            device_name,
            paired_at,
            last_seen_at,
            status
        )
        VALUES (?, ?, ?, ?, 'connected')
        ON CONFLICT(device_id)
        DO UPDATE SET
            device_name = excluded.device_name,
            paired_at = excluded.paired_at,
            last_seen_at = excluded.last_seen_at,
            status = 'connected'
    `).run(
        String(device.deviceId),
        deviceName,
        device.pairedAt || now,
        now
    );

    return getPairedDevice();
}

function getPairedDevice() {
    const connection = getDatabase();
    return connection.prepare(`
        SELECT
            device_id AS deviceId,
            device_name AS deviceName,
            paired_at AS pairedAt,
            last_seen_at AS lastSeenAt,
            status
        FROM paired_devices
        WHERE status = 'connected'
        ORDER BY id DESC
        LIMIT 1
    `).get() || null;
}

function getPairedDeviceById(deviceId) {
    if (!deviceId) {
        return null;
    }

    const connection = getDatabase();
    return connection.prepare(`
        SELECT
            device_id AS deviceId,
            device_name AS deviceName,
            paired_at AS pairedAt,
            last_seen_at AS lastSeenAt,
            status
        FROM paired_devices
        WHERE device_id = ?
        LIMIT 1
    `).get(String(deviceId)) || null;
}

function touchPairedDevice(deviceId) {
    const connection = getDatabase();
    const now = new Date().toISOString();

    if (deviceId) {
        connection.prepare(`
            UPDATE paired_devices
            SET last_seen_at = ?
            WHERE device_id = ? AND status = 'connected'
        `).run(now, String(deviceId));
        return getPairedDeviceById(deviceId);
    }

    connection.prepare(`
        UPDATE paired_devices
        SET last_seen_at = ?
        WHERE status = 'connected'
    `).run(now);

    return getPairedDevice();
}

function getPairedDevices() {
    const connection = getDatabase();
    return connection.prepare(`
        SELECT
            device_id AS deviceId,
            device_name AS deviceName,
            paired_at AS pairedAt,
            last_seen_at AS lastSeenAt,
            status,
            permissions_json AS permissionsJson
        FROM paired_devices
        WHERE status = 'connected'
        ORDER BY id DESC
    `).all();
}

function removePairedDevice(deviceId) {
    const connection = getDatabase();
    if (deviceId) {
        connection.prepare(`
            UPDATE paired_devices
            SET status = 'disconnected'
            WHERE device_id = ?
        `).run(String(deviceId));
        return;
    }

    connection.prepare(`
        UPDATE paired_devices
        SET status = 'disconnected'
    `).run();
}

function saveAuthSession(session) {
    if (!session || !session.sessionId || !session.tokenHash || !session.deviceId) {
        throw new Error('Invalid authentication session data.');
    }

    const connection = getDatabase();
    const now = session.lastActivityAt || session.issuedAt || new Date().toISOString();
    const version = Number.isInteger(session.tokenVersion) ? session.tokenVersion : 1;

    connection.exec('BEGIN IMMEDIATE');
    try {
        // Keep one active session per controller device; do not wipe unrelated devices.
        connection.prepare(`DELETE FROM auth_sessions WHERE device_id = ?`).run(String(session.deviceId));

        connection.prepare(`
            INSERT INTO auth_sessions
            (
                session_id,
                token_hash,
                token_version,
                device_id,
                device_name,
                issued_at,
                last_activity_at,
                expires_at,
                revoked_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
        `).run(
            String(session.sessionId),
            String(session.tokenHash),
            version,
            String(session.deviceId),
            String(session.deviceName || 'Android Device'),
            String(session.issuedAt),
            String(now),
            String(session.expiresAt)
        );
        connection.exec('COMMIT');
    } catch (error) {
        connection.exec('ROLLBACK');
        throw error;
    }

    return {
        sessionId: session.sessionId,
        tokenVersion: version,
        deviceId: session.deviceId,
        deviceName: session.deviceName,
        issuedAt: session.issuedAt,
        lastActivityAt: now,
        expiresAt: session.expiresAt
    };
}

function getAuthSession(deviceId) {
    const connection = getDatabase();
    if (deviceId) {
        return connection.prepare(`
            SELECT
                session_id AS sessionId,
                token_hash AS tokenHash,
                token_version AS tokenVersion,
                device_id AS deviceId,
                device_name AS deviceName,
                issued_at AS issuedAt,
                last_activity_at AS lastActivityAt,
                expires_at AS expiresAt,
                revoked_at AS revokedAt
            FROM auth_sessions
            WHERE device_id = ? AND revoked_at IS NULL
            ORDER BY id DESC
            LIMIT 1
        `).get(String(deviceId)) || null;
    }

    return connection.prepare(`
        SELECT
            session_id AS sessionId,
            token_hash AS tokenHash,
            token_version AS tokenVersion,
            device_id AS deviceId,
            device_name AS deviceName,
            issued_at AS issuedAt,
            last_activity_at AS lastActivityAt,
            expires_at AS expiresAt,
            revoked_at AS revokedAt
        FROM auth_sessions
        WHERE revoked_at IS NULL
        ORDER BY id DESC
        LIMIT 1
    `).get() || null;
}

function getAuthSessionByTokenHash(tokenHash) {
    if (!tokenHash) {
        return null;
    }

    const connection = getDatabase();
    return connection.prepare(`
        SELECT
            session_id AS sessionId,
            token_hash AS tokenHash,
            token_version AS tokenVersion,
            device_id AS deviceId,
            device_name AS deviceName,
            issued_at AS issuedAt,
            last_activity_at AS lastActivityAt,
            expires_at AS expiresAt,
            revoked_at AS revokedAt
        FROM auth_sessions
        WHERE token_hash = ? AND revoked_at IS NULL
        LIMIT 1
    `).get(String(tokenHash)) || null;
}

function touchAuthSessionActivity(sessionId, timestamp = new Date().toISOString()) {
    if (!sessionId) {
        return;
    }
    const connection = getDatabase();
    connection.prepare(`
        UPDATE auth_sessions
        SET last_activity_at = ?
        WHERE session_id = ? AND revoked_at IS NULL
    `).run(String(timestamp), String(sessionId));
}

function removeAuthSession(deviceId) {
    const connection = getDatabase();
    const now = new Date().toISOString();
    if (deviceId) {
        connection.prepare(`
            UPDATE auth_sessions
            SET revoked_at = ?
            WHERE device_id = ? AND revoked_at IS NULL
        `).run(now, String(deviceId));
        return;
    }

    connection.prepare(`
        DELETE FROM auth_sessions
    `).run();
}

// ============================================================
// PERSISTENT PAIRING ATTEMPTS (BRUTE-FORCE PROTECTION)
// ============================================================

function getPairingAttempt(ip) {
    if (!ip) {
        return null;
    }
    const connection = getDatabase();
    return connection.prepare(`
        SELECT
            ip,
            failed_count AS failedCount,
            first_failed_at AS firstFailedAt,
            locked_until AS lockedUntil,
            updated_at AS updatedAt
        FROM pairing_attempts
        WHERE ip = ?
    `).get(String(ip)) || null;
}

function recordFailedPairingAttempt(ip, { maxAttempts = 5, windowMs = 15 * 60 * 1000, lockoutMs = 15 * 60 * 1000, nowMs = Date.now() } = {}) {
    const connection = getDatabase();
    const nowIso = new Date(nowMs).toISOString();
    const existing = getPairingAttempt(ip);

    let failedCount = 1;
    let firstFailedAt = nowIso;
    let lockedUntil = null;

    if (existing) {
        const firstMs = existing.firstFailedAt ? new Date(existing.firstFailedAt).getTime() : 0;
        const lockMs = existing.lockedUntil ? new Date(existing.lockedUntil).getTime() : 0;

        if (lockMs > nowMs) {
            return existing;
        }

        if (!Number.isNaN(firstMs) && (nowMs - firstMs) <= windowMs) {
            failedCount = Number(existing.failedCount || 0) + 1;
            firstFailedAt = existing.firstFailedAt;
        }
    }

    if (failedCount >= maxAttempts) {
        lockedUntil = new Date(nowMs + lockoutMs).toISOString();
    }

    connection.prepare(`
        INSERT INTO pairing_attempts (ip, failed_count, first_failed_at, locked_until, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(ip) DO UPDATE SET
            failed_count = excluded.failed_count,
            first_failed_at = excluded.first_failed_at,
            locked_until = excluded.locked_until,
            updated_at = excluded.updated_at
    `).run(String(ip), failedCount, firstFailedAt, lockedUntil, nowIso);

    return getPairingAttempt(ip);
}

function resetPairingAttempts(ip) {
    const connection = getDatabase();
    if (ip) {
        connection.prepare(`DELETE FROM pairing_attempts WHERE ip = ?`).run(String(ip));
        return;
    }
    connection.prepare(`DELETE FROM pairing_attempts`).run();
}

// ============================================================
// CONFIRMATION CHALLENGES (SINGLE-USE, SESSION/ARGS BOUND)
// ============================================================

function createConfirmationChallenge(challenge) {
    const connection = getDatabase();
    connection.prepare(`
        INSERT INTO confirmation_challenges
        (
            challenge_id,
            token_hash,
            session_id,
            device_id,
            operation,
            args_hash,
            risk_level,
            expires_at,
            used_at,
            created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
    `).run(
        String(challenge.challengeId),
        String(challenge.tokenHash),
        String(challenge.sessionId),
        String(challenge.deviceId),
        String(challenge.operation),
        String(challenge.argsHash),
        String(challenge.riskLevel),
        String(challenge.expiresAt),
        String(challenge.createdAt)
    );
}

function consumeConfirmationChallenge({ tokenHash, sessionId, deviceId, operation, argsHash, nowIso }) {
    const connection = getDatabase();
    connection.exec('BEGIN IMMEDIATE');
    try {
        const row = connection.prepare(`
            SELECT
                challenge_id AS challengeId,
                token_hash AS tokenHash,
                session_id AS sessionId,
                device_id AS deviceId,
                operation,
                args_hash AS argsHash,
                risk_level AS riskLevel,
                expires_at AS expiresAt,
                used_at AS usedAt
            FROM confirmation_challenges
            WHERE token_hash = ?
            LIMIT 1
        `).get(String(tokenHash));

        if (!row) {
            connection.exec('ROLLBACK');
            return { valid: false, reason: 'Invalid confirmation token.' };
        }

        if (row.usedAt) {
            connection.exec('ROLLBACK');
            return { valid: false, reason: 'Confirmation token has already been used.' };
        }

        const nowMs = new Date(nowIso).getTime();
        const expMs = new Date(row.expiresAt).getTime();
        if (Number.isNaN(expMs) || nowMs >= expMs) {
            connection.exec('ROLLBACK');
            return { valid: false, reason: 'Confirmation token has expired.' };
        }

        if (row.sessionId !== sessionId || row.deviceId !== deviceId) {
            connection.exec('ROLLBACK');
            return { valid: false, reason: 'Confirmation token does not match the active session.' };
        }

        if (row.operation !== operation || row.argsHash !== argsHash) {
            connection.exec('ROLLBACK');
            return { valid: false, reason: 'Confirmation token does not match the requested operation or arguments.' };
        }

        const update = connection.prepare(`
            UPDATE confirmation_challenges
            SET used_at = ?
            WHERE challenge_id = ? AND used_at IS NULL
        `).run(String(nowIso), String(row.challengeId));

        if (update.changes !== 1) {
            connection.exec('ROLLBACK');
            return { valid: false, reason: 'Confirmation token has already been used.' };
        }

        connection.exec('COMMIT');
        return { valid: true, challenge: row };
    } catch (error) {
        connection.exec('ROLLBACK');
        throw error;
    }
}

function purgeExpiredConfirmations(nowIso = new Date().toISOString()) {
    const connection = getDatabase();
    connection.prepare(`
        DELETE FROM confirmation_challenges
        WHERE expires_at < ? OR used_at IS NOT NULL
    `).run(String(nowIso));
}

function getRetentionLimit() {
    const raw = getSetting('logRetention');
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
        return 1000;
    }
    return Math.min(Math.max(Math.floor(parsed), 100), 10000);
}

function pruneCommandHistory(retentionLimit = getRetentionLimit()) {
    const connection = getDatabase();
    connection.prepare(`
        DELETE FROM command_history
        WHERE id NOT IN (
            SELECT id
            FROM command_history
            ORDER BY id DESC
            LIMIT ?
        )
    `).run(retentionLimit);
}

function addCommandHistory(commandTypeOrEntry, command, status, message = '') {
    try {
        const connection = getDatabase();

        let entryType;
        let entryCommand;
        let entryStatus;
        let entryMessage;

        if (commandTypeOrEntry && typeof commandTypeOrEntry === 'object') {
            entryType = commandTypeOrEntry.commandType || 'general';
            entryCommand = commandTypeOrEntry.command || 'unknown';
            entryStatus = commandTypeOrEntry.status || 'unknown';
            entryMessage = commandTypeOrEntry.message || '';
        } else {
            entryType = commandTypeOrEntry || 'general';
            entryCommand = command || 'unknown';
            entryStatus = status || 'unknown';
            entryMessage = message || '';
        }

        const safeCommand = redactSensitive(String(entryCommand)).slice(0, 500);
        const safeMessage = redactSensitive(String(entryMessage)).slice(0, 1000);

        connection.prepare(`
            INSERT INTO command_history
            (
                command_type,
                command,
                status,
                message,
                created_at
            )
            VALUES (?, ?, ?, ?, ?)
        `).run(
            String(entryType),
            safeCommand,
            String(entryStatus),
            safeMessage,
            new Date().toISOString()
        );

        pruneCommandHistory();
    } catch (error) {
        safeLogError('[DATABASE] Failed to record command history:', error);
    }
}

function getCommandHistory(limit = 100) {
    const connection = getDatabase();
    const safeLimit = Math.min(Math.max(Math.floor(Number(limit)) || 100, 1), 1000);

    return connection.prepare(`
        SELECT
            id,
            command_type AS commandType,
            command,
            status,
            message,
            created_at AS createdAt
        FROM command_history
        ORDER BY id DESC
        LIMIT ?
    `).all(safeLimit);
}

function clearCommandHistory() {
    const connection = getDatabase();
    connection.prepare(`
        DELETE FROM command_history
    `).run();
}

function getSetting(key) {
    if (!key) {
        return null;
    }

    const connection = getDatabase();
    return connection.prepare(`
        SELECT value
        FROM app_settings
        WHERE key = ?
    `).get(String(key))?.value ?? null;
}

function setSetting(key, value) {
    if (!key) {
        throw new Error('Setting key is required.');
    }

    const connection = getDatabase();
    connection.prepare(`
        INSERT INTO app_settings (key, value)
        VALUES (?, ?)
        ON CONFLICT(key)
        DO UPDATE SET value = excluded.value
    `).run(String(key), String(value));
}

module.exports = {
    dataDirectory,
    databasePath,
    CURRENT_SCHEMA_VERSION,
    initializeDatabase,
    checkpointDatabase,
    closeDatabase,
    checkDatabaseHealth,
    savePairedDevice,
    getPairedDevice,
    getPairedDevices,
    getPairedDeviceById,
    touchPairedDevice,
    removePairedDevice,
    saveAuthSession,
    getAuthSession,
    getAuthSessionByTokenHash,
    touchAuthSessionActivity,
    removeAuthSession,
    getPairingAttempt,
    recordFailedPairingAttempt,
    resetPairingAttempts,
    createConfirmationChallenge,
    consumeConfirmationChallenge,
    purgeExpiredConfirmations,
    addCommandHistory,
    getCommandHistory,
    clearCommandHistory,
    pruneCommandHistory,
    getSetting,
    setSetting
};
