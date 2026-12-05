'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const { addCommandHistory } = require('./database.service');
const { HttpError } = require('../utils/http.util');

/*
 * ADC Application Controller
 *
 * Supported actions:
 *   open  - Launch an application.
 *   close - Close processes launched and tracked by ADC.
 *
 * Safety:
 * Uses verified PID-based termination instead of taskkill /IM.
 * Never closes pre-existing or unrelated processes.
 */

const BROWSER_CANDIDATES = {
    chrome: [
        path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')
    ],

    edge: [
        path.join(process.env.PROGRAMFILES || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ],

    firefox: [
        path.join(process.env.PROGRAMFILES || '', 'Mozilla Firefox', 'firefox.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] || '', 'Mozilla Firefox', 'firefox.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Mozilla Firefox', 'firefox.exe')
    ]
};

const APPLICATION_CANDIDATES = {
    notepad: [
        path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'notepad.exe')
    ],

    vscode: [
        process.env.ADC_VSCODE_PATH || '',
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
        path.join(process.env.PROGRAMFILES || '', 'Microsoft VS Code', 'Code.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft VS Code', 'Code.exe')
    ],

    calculator: [
        path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'calc.exe')
    ]
};

const DISPLAY_NAMES = {
    chrome: 'Google Chrome',
    edge: 'Microsoft Edge',
    firefox: 'Mozilla Firefox',
    notepad: 'Notepad',
    vscode: 'Visual Studio Code',
    calculator: 'Windows Calculator'
};

// Lowercase Windows ProcessName values (without .exe) allowed for each app.
const EXPECTED_PROCESS_NAMES = {
    chrome: ['chrome'],
    edge: ['msedge'],
    firefox: ['firefox'],
    notepad: ['notepad'],
    vscode: ['code'],
    calculator: ['calculatorapp', 'calculator', 'calc']
};

const ALIASES = {
    chrome: 'chrome',
    'google chrome': 'chrome',

    edge: 'edge',
    'microsoft edge': 'edge',

    firefox: 'firefox',
    'mozilla firefox': 'firefox',

    notepad: 'notepad',
    'windows notepad': 'notepad',

    'vs code': 'vscode',
    'visual studio code': 'vscode',
    'visualstudio code': 'vscode',
    visualstudio: 'vscode',
    vscode: 'vscode',

    calculator: 'calculator',
    'windows calculator': 'calculator',
    'windows calculator app': 'calculator',
    calc: 'calculator'
};

// Tracks processes launched by ADC: Map<applicationName, Map<pid, { pid, processName, launchedAt }>>
const launchedProcesses = new Map();

function normalizeApplicationName(application) {
    const value = String(application || '').trim().toLowerCase();
    return ALIASES[value] || value;
}

function assertWindows() {
    if (process.platform !== 'win32') {
        throw new HttpError(501, 'Application control is supported on Windows only.');
    }
}

function firstExistingPath(candidates) {
    return candidates.find(candidate => {
        if (!candidate) return false;
        try {
            return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
        } catch {
            return false;
        }
    }) || null;
}

function buildCleanEnvironment() {
    const env = { ...process.env };

    for (const key of Object.keys(env)) {
        const upper = key.toUpperCase();
        if (
            upper === 'ELECTRON_RUN_AS_NODE' ||
            upper === 'ELECTRON_NO_ATTACH_CONSOLE' ||
            upper.startsWith('VSCODE_')
        ) {
            delete env[key];
        }
    }

    return env;
}

function findOnPath(command) {
    return new Promise(resolve => {
        execFile(
            'where.exe',
            [command],
            { windowsHide: true, timeout: 4000 },
            (error, stdout) => {
                if (error || !stdout) {
                    resolve(null);
                    return;
                }

                const match = stdout
                    .split(/\r?\n/)
                    .map(line => line.trim())
                    .find(line =>
                        line &&
                        fs.existsSync(line) &&
                        !/\.(cmd|bat)$/i.test(line)
                    );

                resolve(match || null);
            }
        );
    });
}

async function resolveExecutable(application) {
    const candidates =
        BROWSER_CANDIDATES[application] ||
        APPLICATION_CANDIDATES[application];

    let executable = firstExistingPath(candidates || []);

    if (!executable && application === 'vscode') {
        executable = await findOnPath('code.exe');

        if (!executable) {
            const codeCommand = await findOnPath('code');
            if (codeCommand) {
                const installDirectory = path.dirname(path.dirname(codeCommand));
                const possibleExe = path.join(installDirectory, 'Code.exe');
                if (fs.existsSync(possibleExe)) {
                    executable = possibleExe;
                }
            }
        }
    }

    if (!executable && BROWSER_CANDIDATES[application]) {
        const commandName = {
            chrome: 'chrome.exe',
            edge: 'msedge.exe',
            firefox: 'firefox.exe'
        }[application];

        executable = await findOnPath(commandName);
    }

    if (!executable && (application === 'notepad' || application === 'calculator')) {
        executable = await findOnPath(application === 'notepad' ? 'notepad.exe' : 'calc.exe');
    }

    if (!executable) {
        if (application === 'vscode') {
            throw new HttpError(
                404,
                'Code.exe was not found. Set ADC_VSCODE_PATH in the agent .env file.'
            );
        }

        throw new HttpError(
            404,
            `${DISPLAY_NAMES[application]} executable was not found on this computer.`
        );
    }

    return executable;
}

function getMatchingRunningProcesses(application) {
    const names = EXPECTED_PROCESS_NAMES[application] || [];
    if (names.length === 0) {
        return Promise.resolve([]);
    }

    return new Promise((resolve) => {
        execFile(
            'powershell.exe',
            [
                '-NoProfile',
                '-NonInteractive',
                '-Command',
                'Get-Process -ErrorAction SilentlyContinue | Select-Object Id, ProcessName | ConvertTo-Json -Compress'
            ],
            { windowsHide: true, timeout: 4000 },
            (error, stdout) => {
                if (error || !stdout) {
                    resolve([]);
                    return;
                }
                try {
                    const parsed = JSON.parse(stdout.trim());
                    const list = Array.isArray(parsed) ? parsed : [parsed];
                    const allowed = new Set(names);
                    const matches = list
                        .filter(p => p && typeof p.Id === 'number' && typeof p.ProcessName === 'string')
                        .filter(p => allowed.has(p.ProcessName.toLowerCase()))
                        .map(p => ({ pid: p.Id, processName: p.ProcessName }));
                    resolve(matches);
                } catch {
                    resolve([]);
                }
            }
        );
    });
}

function getProcessInfoByPid(pid) {
    return new Promise((resolve) => {
        execFile(
            'powershell.exe',
            [
                '-NoProfile',
                '-NonInteractive',
                '-Command',
                '$p = Get-Process -Id ([int]$env:ADC_CHECK_PID) -ErrorAction SilentlyContinue; ' +
                'if ($p) { [PSCustomObject]@{ Id = $p.Id; ProcessName = $p.ProcessName } | ConvertTo-Json -Compress } ' +
                'else { "null" }'
            ],
            {
                windowsHide: true,
                timeout: 4000,
                env: {
                    ...process.env,
                    ADC_CHECK_PID: String(pid)
                }
            },
            (error, stdout) => {
                if (error || !stdout) {
                    resolve(null);
                    return;
                }
                const trimmed = stdout.trim();
                if (!trimmed || trimmed === 'null') {
                    resolve(null);
                    return;
                }
                try {
                    const parsed = JSON.parse(trimmed);
                    resolve(parsed && typeof parsed.Id === 'number' ? parsed : null);
                } catch {
                    resolve(null);
                }
            }
        );
    });
}

function rememberProcess(application, pid, processName) {
    if (!Number.isInteger(pid) || pid <= 0) return;

    if (!launchedProcesses.has(application)) {
        launchedProcesses.set(application, new Map());
    }

    launchedProcesses.get(application).set(pid, {
        pid,
        processName: String(processName || EXPECTED_PROCESS_NAMES[application]?.[0] || application).toLowerCase(),
        launchedAt: Date.now()
    });
}

function forgetProcess(application, pid) {
    const pids = launchedProcesses.get(application);
    if (!pids) return;

    pids.delete(pid);
    if (pids.size === 0) {
        launchedProcesses.delete(application);
    }
}

function launchExecutable(application, executable) {
    return new Promise((resolve, reject) => {
        let child;

        try {
            child = spawn(executable, [], {
                detached: true,
                windowsHide: false,
                shell: false,
                stdio: 'ignore',
                env: buildCleanEnvironment()
            });
        } catch (error) {
            reject(error);
            return;
        }

        let settled = false;
        let exitedQuickly = false;

        child.once('error', error => {
            if (settled) return;
            settled = true;
            reject(error);
        });

        child.once('exit', () => {
            exitedQuickly = true;
            if (child.pid) {
                // Keep entry temporarily until post-spawn verification checks if it handed off.
                setTimeout(() => {
                    getProcessInfoByPid(child.pid).then(info => {
                        if (!info) {
                            forgetProcess(application, child.pid);
                        }
                    });
                }, 1500).unref();
            }
        });

        child.once('spawn', () => {
            if (settled) return;
            settled = true;

            const pid = child.pid;
            const baseName = path.basename(executable, path.extname(executable)).toLowerCase();

            if (pid) {
                rememberProcess(application, pid, baseName);
            }

            child.unref();

            resolve({
                pid: pid || null,
                executable,
                exitedQuickly: () => exitedQuickly
            });
        });
    });
}

async function detectNewlySpawnedProcesses(application, preExistingPids, spawnedPid) {
    // Wait briefly so UWP / launcher stubs (e.g. calc.exe -> CalculatorApp.exe, Windows 11 Notepad) finish spawning.
    for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 200));

        const current = await getMatchingRunningProcesses(application);
        const newlyCreated = current.filter(
            proc => !preExistingPids.has(proc.pid) && proc.pid !== spawnedPid
        );

        if (newlyCreated.length > 0) {
            for (const proc of newlyCreated) {
                rememberProcess(application, proc.pid, proc.processName);
            }
            return newlyCreated.map(p => p.pid);
        }
    }

    return [];
}

async function openApplication(application) {
    assertWindows();

    const executable = await resolveExecutable(application);
    const preExisting = await getMatchingRunningProcesses(application);
    const preExistingPids = new Set(preExisting.map(p => p.pid));

    const launched = await launchExecutable(application, executable);
    const trackedPids = [];

    if (launched.pid) {
        const spawnedInfo = await getProcessInfoByPid(launched.pid);
        if (spawnedInfo) {
            trackedPids.push(launched.pid);
        } else {
            forgetProcess(application, launched.pid);
        }
    }

    // Always check for newly spawned child/UWP processes if launcher stub exited or spawned helpers.
    if (trackedPids.length === 0 || application === 'calculator' || application === 'notepad') {
        const extraPids = await detectNewlySpawnedProcesses(
            application,
            preExistingPids,
            launched.pid
        );
        for (const pid of extraPids) {
            if (!trackedPids.includes(pid)) {
                trackedPids.push(pid);
            }
        }
    }

    return {
        success: true,
        action: 'open',
        application,
        pid: trackedPids[0] || launched.pid,
        trackedPids,
        message: `${DISPLAY_NAMES[application]} launch request was started.`
    };
}

function terminateProcessTree(pid, force = true) {
    return new Promise((resolve, reject) => {
        const args = ['/PID', String(pid), '/T'];
        if (force) {
            args.push('/F');
        }

        execFile(
            'taskkill.exe',
            args,
            {
                windowsHide: true,
                timeout: 10000
            },
            (error, stdout, stderr) => {
                if (error) {
                    const details = String(stderr || stdout || error.message || '').trim();
                    reject(
                        new Error(details || `Windows could not terminate process ${pid}.`)
                    );
                    return;
                }
                resolve();
            }
        );
    });
}

async function closeApplication(application) {
    assertWindows();

    const pidMap = launchedProcesses.get(application);

    if (!pidMap || pidMap.size === 0) {
        throw new HttpError(
            409,
            `ADC has no tracked ${DISPLAY_NAMES[application]} process to close. ` +
            'It may have been opened before ADC started, or Windows may have handed it to an existing process.'
        );
    }

    const expectedNames = new Set(EXPECTED_PROCESS_NAMES[application] || []);
    const entries = [...pidMap.values()];
    const closed = [];
    const failures = [];

    for (const entry of entries) {
        const pid = entry.pid;

        // Verify the PID still exists and belongs to the expected application before terminating.
        const running = await getProcessInfoByPid(pid);
        if (!running) {
            forgetProcess(application, pid);
            continue;
        }

        if (!expectedNames.has(running.ProcessName.toLowerCase())) {
            // PID was reused by an unrelated process — never kill it.
            forgetProcess(application, pid);
            failures.push(
                `PID ${pid} is no longer ${DISPLAY_NAMES[application]} (found ${running.ProcessName}); skipped for safety.`
            );
            continue;
        }

        try {
            // Try graceful close first, then force if needed.
            try {
                await terminateProcessTree(pid, false);
                await new Promise(resolve => setTimeout(resolve, 250));
                const stillRunning = await getProcessInfoByPid(pid);
                if (stillRunning) {
                    await terminateProcessTree(pid, true);
                }
            } catch {
                await terminateProcessTree(pid, true);
            }

            forgetProcess(application, pid);
            closed.push(pid);
        } catch (error) {
            const message = error.message || '';
            if (/not found|no running instance|does not exist|cannot find/i.test(message)) {
                forgetProcess(application, pid);
            } else {
                failures.push(`PID ${pid}: ${message}`);
            }
        }
    }

    if (closed.length === 0) {
        throw new HttpError(
            409,
            failures.join('; ') ||
            `ADC has no active tracked ${DISPLAY_NAMES[application]} process to close.`
        );
    }

    return {
        success: true,
        action: 'close',
        application,
        closedPids: closed,
        message:
            `${DISPLAY_NAMES[application]} close request was sent to ` +
            `${closed.length} ADC-launched process(es).`
    };
}

function recordHistory(action, application, status, message) {
    try {
        addCommandHistory(
            'application',
            `${action}:${application}`,
            status,
            message
        );
    } catch (error) {
        console.error('ADC could not write application command history:', error.message);
    }
}

async function executeApplicationCommand(action, application) {
    if (typeof action !== 'string' || typeof application !== 'string') {
        throw new HttpError(400, 'action and application must be strings.');
    }

    const normalizedAction = action.trim().toLowerCase();
    const normalizedApplication = normalizeApplicationName(application);

    if (!['open', 'close'].includes(normalizedAction)) {
        throw new HttpError(
            400,
            `Unsupported application action: ${normalizedAction || '(empty)'}. Use "open" or "close".`
        );
    }

    if (!Object.prototype.hasOwnProperty.call(DISPLAY_NAMES, normalizedApplication)) {
        throw new HttpError(
            400,
            `Unsupported application: ${normalizedApplication || '(empty)'}.`
        );
    }

    try {
        const result = normalizedAction === 'open'
            ? await openApplication(normalizedApplication)
            : await closeApplication(normalizedApplication);

        recordHistory(normalizedAction, normalizedApplication, 'success', result.message);
        return result;
    } catch (error) {
        const message = (error && error.message) || 'Unknown application-control error.';
        recordHistory(normalizedAction, normalizedApplication, 'failed', message);
        console.error(`${normalizedAction} ${normalizedApplication} failed:`, message);

        if (error instanceof HttpError) {
            throw error;
        }
        throw new HttpError(500, message);
    }
}

module.exports = {
    DISPLAY_NAMES,
    EXPECTED_PROCESS_NAMES,
    normalizeApplicationName,
    executeApplicationCommand
};
