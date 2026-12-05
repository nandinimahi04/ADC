'use strict';

/*
 * Runs one of the agent's own, fixed PowerShell scripts.
 *
 * - The script text is always a constant written in this code base. Values
 *   from requests are passed only through ADC_* environment variables and read
 *   inside the script as data ($env:ADC_...), never pasted into the script.
 * - No profile, non-interactive, hidden window, time limit and output cap.
 */

const { spawn } = require('child_process');

const DEFAULT_TIMEOUT_MS = 10000;
const MAX_OUTPUT_BYTES = 256 * 1024;

function runFixedPowerShell(script, env = {}, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    for (const key of Object.keys(env)) {
        if (!/^ADC_[A-Z0-9_]+$/.test(key)) {
            return Promise.reject(new Error(`Refusing unexpected environment variable name: ${key}`));
        }
    }

    return new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
                {
                    windowsHide: true,
                    shell: false,
                    stdio: ['ignore', 'pipe', 'pipe'],
                    env: { ...process.env, ...env }
                }
            );
        } catch (error) {
            reject(error);
            return;
        }

        let stdout = '';
        let stderr = '';
        let settled = false;

        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error) reject(error); else resolve(value);
        };

        const timer = setTimeout(() => {
            child.kill();
            finish(new Error('The Windows operation timed out.'));
        }, timeoutMs);

        child.stdout.on('data', chunk => {
            stdout += chunk.toString('utf8');
            if (stdout.length > MAX_OUTPUT_BYTES) {
                child.kill();
                finish(new Error('The Windows operation returned too much data.'));
            }
        });
        child.stderr.on('data', chunk => {
            if (stderr.length < 4096) stderr += chunk.toString('utf8');
        });
        child.once('error', error => finish(error));
        child.once('close', code => {
            if (code === 0) {
                finish(null, stdout.trim());
            } else {
                finish(new Error(stderr.trim().split(/\r?\n/)[0] || 'Windows operation failed.'));
            }
        });
    });
}

module.exports = { runFixedPowerShell };
