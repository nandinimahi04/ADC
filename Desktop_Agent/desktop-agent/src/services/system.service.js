const { spawn } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const { addCommandHistory } = require('./database.service');
const { HttpError } = require('../utils/http.util');

/**
 * Supported system commands.
 * Each command maps to a safe, explicit Windows operation.
 */
const SYSTEM_COMMANDS = {
    shutdown: {
        command: 'shutdown.exe',
        args: ['/s', '/t', '0'],
        description: 'Shut down the computer'
    },

    restart: {
        command: 'shutdown.exe',
        args: ['/r', '/t', '0'],
        description: 'Restart the computer'
    },

    lock: {
        command: 'rundll32.exe',
        args: ['user32.dll,LockWorkStation'],
        description: 'Lock the workstation'
    },

    sleep: {
        command: 'rundll32.exe',
        args: ['powrprof.dll,SetSuspendState', '0,1,0'],
        description: 'Put the computer to sleep'
    }
};

function executeSystemCommand(rawCommand) {
    return new Promise((resolve, reject) => {
        if (typeof rawCommand !== 'string' || !rawCommand.trim()) {
            const error = new HttpError(400, 'command is required');
            addCommandHistory('system', String(rawCommand || ''), 'failed', error.message);
            return reject(error);
        }

        const command = rawCommand.trim().toLowerCase();
        const config = SYSTEM_COMMANDS[command];

        if (!config) {
            const error = new HttpError(
                400,
                `Invalid command. Allowed: ${Object.keys(SYSTEM_COMMANDS).join(', ')}`
            );

            addCommandHistory('system', command, 'failed', error.message);
            return reject(error);
        }

        if (process.platform !== 'win32') {
            const error = new HttpError(501, 'System commands are supported on Windows only.');
            addCommandHistory('system', command, 'failed', error.message);
            return reject(error);
        }

        console.log(`Executing system command: ${command} (${config.description})`);

        const child = spawn(config.command, config.args, {
            detached: true,
            windowsHide: true,
            shell: false
        });

        let settled = false;

        child.once('error', (error) => {
            if (settled) return;
            settled = true;

            addCommandHistory(
                'system',
                command,
                'failed',
                error.message || 'System command failed'
            );

            reject(error);
        });

        child.once('spawn', () => {
            if (settled) return;
            settled = true;

            child.unref();

            addCommandHistory(
                'system',
                command,
                'success',
                `System command "${command}" started successfully`
            );

            resolve({
                command,
                description: config.description,
                status: 'executed'
            });
        });
    });
}

/**
 * Get the predefined Windows temporary directories.
 * Deduplicated case-insensitively so %TEMP% and %TMP% are not cleaned twice.
 */
function getTempDirectories() {
    if (process.platform !== 'win32') {
        return [];
    }

    const candidates = [];
    if (process.env.TEMP) candidates.push(process.env.TEMP);
    if (process.env.TMP) candidates.push(process.env.TMP);

    const windowsDirectory = process.env.WINDIR || process.env.SystemRoot;
    if (windowsDirectory) {
        candidates.push(path.join(windowsDirectory, 'Temp'));
    }

    const uniqueByLower = new Map();
    for (const candidate of candidates) {
        const resolved = path.win32.resolve(candidate);
        const key = resolved.toLowerCase();
        if (!uniqueByLower.has(key)) {
            uniqueByLower.set(key, resolved);
        }
    }

    return [...uniqueByLower.values()];
}

function isPermissionError(error) {
    return Boolean(error && (error.code === 'EACCES' || error.code === 'EPERM'));
}

async function cleanDirectory(directory, result, isRoot = true) {
    let entries;
    try {
        entries = await fsp.readdir(directory, { withFileTypes: true });
    } catch (error) {
        if (error && error.code === 'ENOENT') {
            return;
        }
        if (isPermissionError(error)) {
            result.permissionDenied++;
        }
        result.skipped++;
        return;
    }

    for (const entry of entries) {
        const target = path.join(directory, entry.name);

        try {
            // Never traverse or delete symlinks / junctions inside temp folders.
            if (entry.isSymbolicLink()) {
                result.skipped++;
                continue;
            }

            const stats = await fsp.lstat(target);
            if (stats.isSymbolicLink()) {
                result.skipped++;
                continue;
            }

            if (stats.isDirectory()) {
                await cleanDirectory(target, result, false);

                try {
                    await fsp.rmdir(target);
                    result.directoriesRemoved++;
                } catch (dirError) {
                    if (isPermissionError(dirError)) {
                        result.permissionDenied++;
                    }
                    // Non-empty / locked directories are expected in active temp folders.
                }
                continue;
            }

            if (stats.isFile()) {
                try {
                    await fsp.unlink(target);
                    result.filesRemoved++;
                    result.bytesFreed += stats.size;
                } catch (unlinkError) {
                    if (isPermissionError(unlinkError)) {
                        result.permissionDenied++;
                    }
                    result.skipped++;
                }
            }
        } catch (entryError) {
            if (isPermissionError(entryError)) {
                result.permissionDenied++;
            }
            result.skipped++;
        }
    }

    if (isRoot) {
        result.directoriesChecked++;
    }
}

async function cleanupTempFiles() {
    if (process.platform !== 'win32') {
        const error = new HttpError(
            501,
            'Temporary file cleanup is supported on Windows only.'
        );
        addCommandHistory('system', 'cleanup-temp', 'failed', error.message);
        throw error;
    }

    try {
        const directories = getTempDirectories();
        const existingDirectories = [];

        for (const directory of directories) {
            try {
                const stat = await fsp.stat(directory);
                if (stat.isDirectory()) {
                    existingDirectories.push(directory);
                }
            } catch {
                // Skip non-existent or inaccessible root directory.
            }
        }

        const result = {
            filesRemoved: 0,
            directoriesRemoved: 0,
            bytesFreed: 0,
            skipped: 0,
            permissionDenied: 0,
            directoriesChecked: 0
        };

        for (const directory of existingDirectories) {
            console.log(`Cleaning temporary directory: ${directory}`);
            await cleanDirectory(directory, result, true);
        }

        const spaceFreedMB =
            Math.round((result.bytesFreed / 1024 / 1024) * 100) / 100;

        const message =
            `Removed ${result.filesRemoved} files, ` +
            `freed ${spaceFreedMB} MB, ` +
            `skipped ${result.skipped} items` +
            (result.permissionDenied > 0
                ? ` (${result.permissionDenied} permission-protected).`
                : '.');

        addCommandHistory('system', 'cleanup-temp', 'success', message);
        console.log(`Temporary file cleanup completed: ${message}`);

        return {
            success: true,
            command: 'cleanup-temp',
            message,
            filesRemoved: result.filesRemoved,
            directoriesRemoved: result.directoriesRemoved,
            bytesFreed: result.bytesFreed,
            spaceFreedMB,
            skipped: result.skipped,
            permissionDenied: result.permissionDenied,
            directoriesChecked: result.directoriesChecked
        };
    } catch (error) {
        addCommandHistory(
            'system',
            'cleanup-temp',
            'failed',
            error.message || 'Temporary file cleanup failed'
        );
        throw error;
    }
}

module.exports = {
    SYSTEM_COMMANDS,
    executeSystemCommand,
    cleanupTempFiles
};
