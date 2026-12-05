'use strict';

/*
 * Reads or clears the laptop's clipboard (text only).
 *
 * Safety:
 * - Both operations need a server-issued confirmation from a phone
 *   (clipboard.read and clipboard.clear are HIGH risk).
 * - Clipboard text is never logged or stored in the command history: only
 *   that a read or clear happened, and how many characters were returned.
 * - At most MAX_TEXT_LENGTH characters are returned.
 * - Fixed commands only; nothing from the request reaches PowerShell or clip.exe.
 */

const { spawn } = require('child_process');

const { HttpError } = require('../utils/http.util');
const { addCommandHistory } = require('./database.service');
const { runFixedPowerShell } = require('../utils/powershell.util');

const MAX_TEXT_LENGTH = 2000;

const READ_SCRIPT = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$text = Get-Clipboard -Raw -Format Text -ErrorAction SilentlyContinue',
    'if ($null -eq $text) { $text = "" }',
    // Base64 keeps line breaks and any character intact through stdout.
    '[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$text))'
].join('\n');

/** Empties the clipboard by sending clip.exe empty input. */
function clearWithClip() {
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn('clip.exe', [], { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
        } catch (error) {
            reject(error);
            return;
        }
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error('Timed out.'));
        }, 5000);
        child.once('error', error => {
            clearTimeout(timer);
            reject(error);
        });
        child.once('close', code => {
            clearTimeout(timer);
            if (code === 0) resolve(); else reject(new Error('clip.exe failed.'));
        });
        child.stdin.end();
    });
}

// Replaceable in tests so they never touch the real clipboard.
const deps = {
    readRaw: () => runFixedPowerShell(READ_SCRIPT, {}),
    clear: clearWithClip
};

function assertWindows() {
    if (process.platform !== 'win32') {
        throw new HttpError(501, 'Clipboard access is supported on Windows only.');
    }
}

function record(command, status, message) {
    try {
        addCommandHistory('clipboard', command, status, message);
    } catch {
        // history is best effort
    }
}

async function readClipboard() {
    assertWindows();
    let text;
    try {
        const encoded = String(await deps.readRaw() || '').trim();
        text = Buffer.from(encoded, 'base64').toString('utf8');
    } catch {
        record('read', 'failed', 'Clipboard could not be read.');
        throw new HttpError(500, 'Unable to read the clipboard.');
    }

    const length = text.length;
    const truncated = length > MAX_TEXT_LENGTH;
    const visible = truncated ? text.slice(0, MAX_TEXT_LENGTH) : text;
    // Only the size is recorded, never the text.
    record('read', 'success', `${length} characters`);
    return { text: visible, length, truncated, empty: length === 0 };
}

async function clearClipboard() {
    assertWindows();
    try {
        await deps.clear();
    } catch {
        record('clear', 'failed', 'Clipboard could not be cleared.');
        throw new HttpError(500, 'Unable to clear the clipboard.');
    }
    record('clear', 'success', 'Clipboard cleared');
    return { message: 'Clipboard cleared.' };
}

module.exports = {
    MAX_TEXT_LENGTH,
    readClipboard,
    clearClipboard,
    _deps: deps
};
