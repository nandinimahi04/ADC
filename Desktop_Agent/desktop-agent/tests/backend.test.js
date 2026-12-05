const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-test-db-'));
const allowedFilesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-allowed-root-'));
process.env.ADC_DATA_DIR = tempDataDir;
process.env.ADC_ALLOWED_DIRS = allowedFilesRoot;

// Mock @nut-tree-fork/nut-js before loading app/input.service so tests never inject real OS input.
const nutEvents = [];
let nutFailOnPressKey = false;
let nutFailOnDragMove = false;
let currentMousePos = { x: 100, y: 200 };

const nutModulePath = require.resolve('@nut-tree-fork/nut-js');
const realNut = require('@nut-tree-fork/nut-js');
require.cache[nutModulePath] = {
    id: nutModulePath,
    filename: nutModulePath,
    loaded: true,
    exports: {
        ...realNut,
        keyboard: {
            config: { autoDelayMs: 300 },
            async type(text) {
                nutEvents.push(['type', text]);
            },
            async pressKey(key) {
                nutEvents.push(['keyDown', key]);
                if (nutFailOnPressKey && key === realNut.Key.C) {
                    throw new Error('Simulated key press failure');
                }
            },
            async releaseKey(key) {
                nutEvents.push(['keyUp', key]);
            }
        },
        mouse: {
            config: { autoDelayMs: 300 },
            async getPosition() {
                return { ...currentMousePos };
            },
            async setPosition(pt) {
                currentMousePos = { x: pt.x, y: pt.y };
                nutEvents.push(['mouseMove', pt.x, pt.y]);
            },
            async move(pathArg) {
                if (nutFailOnDragMove) {
                    throw new Error('Simulated drag failure');
                }
                const pts = await pathArg;
                const last = pts[pts.length - 1];
                currentMousePos = { x: last.x, y: last.y };
                nutEvents.push(['mousePathMove', last.x, last.y]);
            },
            async click(btn) {
                nutEvents.push(['mouseClick', btn]);
            },
            async doubleClick(btn) {
                nutEvents.push(['mouseDoubleClick', btn]);
            },
            async pressButton(btn) {
                nutEvents.push(['mouseDown', btn]);
            },
            async releaseButton(btn) {
                nutEvents.push(['mouseUp', btn]);
            },
            async scrollDown(amount) {
                nutEvents.push(['scrollDown', amount]);
            },
            async scrollUp(amount) {
                nutEvents.push(['scrollUp', amount]);
            },
            async scrollLeft(amount) {
                nutEvents.push(['scrollLeft', amount]);
            },
            async scrollRight(amount) {
                nutEvents.push(['scrollRight', amount]);
            }
        }
    }
};

const app = require('../server');
const dbService = require('../src/services/database.service');
const pairingService = require('../src/services/pairing.service');
const authService = require('../src/services/auth.service');
const appService = require('../src/services/application.service');
const deviceConfig = require('../src/config/device.config');
const dpapiUtil = require('../src/utils/dpapi.util');
const tlsUtil = require('../src/utils/tls.util');
const { isPrivateLanIp, isLoopbackIp } = require('../src/utils/network.util');
const { isAllowedCorsOrigin } = require('../src/middleware/security.middleware');
const { resetAllRateLimiters } = require('../src/middleware/rate-limit.middleware');
const { redactSensitive } = require('../src/utils/logger.util');

let server;
let baseUrl;

function request(method, urlPath, { headers = {}, body, rawBody } = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(urlPath, baseUrl);
        const payload = rawBody !== undefined
            ? rawBody
            : (body !== undefined ? JSON.stringify(body) : undefined);

        const reqHeaders = { ...headers };
        if (payload !== undefined) {
            if (!reqHeaders['Content-Type']) {
                reqHeaders['Content-Type'] = 'application/json';
            }
            if (!reqHeaders['Content-Length']) {
                reqHeaders['Content-Length'] = Buffer.byteLength(payload);
            }
        }

        const req = http.request(
            url,
            { method, headers: reqHeaders },
            (res) => {
                let data = '';
                res.on('data', chunk => { data += chunk; });
                res.on('end', () => {
                    let parsed = null;
                    try {
                        parsed = data ? JSON.parse(data) : null;
                    } catch {
                        parsed = data;
                    }
                    resolve({ status: res.statusCode, headers: res.headers, body: parsed });
                });
            }
        );

        req.on('error', reject);
        if (payload !== undefined) {
            req.write(payload);
        }
        req.end();
    });
}

async function pairAndGetToken() {
    const pairRes = await request('POST', '/pair', { body: {} });
    assert.equal(pairRes.status, 200);
    const { pairingData, pairingPin } = pairRes.body.data;
    // Default: scanning the QR code is enough, no PIN is issued or needed.
    assert.equal(pairingPin, undefined);
    assert.equal(pairingData.pinRequired, undefined);

    const verifyRes = await request('POST', '/pair/verify', {
        body: {
            deviceId: pairingData.deviceId,
            pairingToken: pairingData.pairingToken,
            pairingPin,
            deviceName: 'Test Phone'
        }
    });
    assert.equal(verifyRes.status, 200);
    return {
        pairingData,
        pairingPin,
        accessToken: verifyRes.body.data.authentication.accessToken,
        sessionId: verifyRes.body.data.authentication.sessionId
    };
}

async function issueConfirmToken(accessToken, operation, args = {}) {
    const res = await request('POST', '/confirm/challenge', {
        headers: { Authorization: `Bearer ${accessToken}` },
        body: { operation, args }
    });
    assert.equal(res.status, 201);
    return res.body.data.confirmToken;
}

test.before(async () => {
    await new Promise((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            baseUrl = `http://127.0.0.1:${addr.port}`;
            resolve();
        });
    });
});

test.after(async () => {
    if (server) {
        await new Promise((resolve) => server.close(resolve));
    }
    // Clean up temporary test database and allowed root directories
    try {
        fs.rmSync(tempDataDir, { recursive: true, force: true });
        fs.rmSync(allowedFilesRoot, { recursive: true, force: true });
    } catch {
        // Ignore locked WAL files on Windows cleanup
    }
});

test('Public endpoints: GET / and GET /health return 200 with honest HTTP transport metadata', async () => {
    const rootRes = await request('GET', '/');
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.body.success, true);
    assert.equal(rootRes.body.transport.protocol, 'http');
    assert.equal(rootRes.body.transport.encrypted, false);
    assert.equal(rootRes.body.transport.lanOnly, true);
    assert.equal(rootRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(rootRes.headers['x-frame-options'], 'DENY');
    assert.equal(rootRes.headers['strict-transport-security'], undefined);

    const healthRes = await request('GET', '/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.body.success, true);
    assert.equal(healthRes.body.status, 'healthy');
    assert.equal(healthRes.body.database, 'healthy');
    assert.equal(healthRes.body.transport.encrypted, false);
    assert.equal(typeof healthRes.body.cpu.utilization, 'number');
});

test('Auth middleware blocks all sensitive routes without valid Bearer token', async () => {
    authService.revokeAuthentication();

    const protectedEndpoints = [
        ['GET', '/system/info'],
        ['POST', '/system'],
        ['POST', '/system/cleanup-temp'],
        ['POST', '/application'],
        ['GET', '/files/drives'],
        ['GET', '/files/list?path=C:\\'],
        ['POST', '/input/keyboard/type'],
        ['POST', '/input/mouse/move'],
        ['GET', '/logs'],
        ['DELETE', '/logs'],
        ['GET', '/settings'],
        ['PUT', '/settings'],
        ['GET', '/device'],
        ['GET', '/admin/devices'],
        ['POST', '/admin/devices/disconnect'],
        ['GET', '/admin/logs'],
        ['DELETE', '/admin/logs'],
        ['GET', '/admin/settings'],
        ['PUT', '/admin/settings'],
        ['POST', '/pair/unpair']
    ];

    for (const [method, urlPath] of protectedEndpoints) {
        const res = await request(method, urlPath);
        assert.equal(res.status, 401, `Expected 401 for ${method} ${urlPath}, got ${res.status}`);
        assert.equal(res.body.success, false);
    }

    // Malformed auth headers
    const malformed = await request('GET', '/logs', {
        headers: { Authorization: 'Basic abc123' }
    });
    assert.equal(malformed.status, 401);

    const badToken = await request('GET', '/logs', {
        headers: { Authorization: 'Bearer invalid_token_value' }
    });
    assert.equal(badToken.status, 401);
});

test('Pairing enforces 5-minute TTL, single-use validation, 24h token expiry, and revocation on unpair/disconnect', async () => {
    // 1. Check 5-minute TTL on generated pairing QR
    const qrRes = await request('POST', '/pair', { body: {} });
    assert.equal(qrRes.status, 200);
    const { pairingData, pairingPin } = qrRes.body.data;
    const ttlMs = new Date(pairingData.expiresAt).getTime() - new Date(pairingData.timestamp).getTime();
    assert.equal(ttlMs, 5 * 60 * 1000);

    // 2. Test 5-minute expiration
    const realNow = Date.now;
    try {
        Date.now = () => new Date(pairingData.expiresAt).getTime() + 1000;
        const expiredRes = await request('POST', '/pair/verify', {
            body: {
                deviceId: pairingData.deviceId,
                pairingToken: pairingData.pairingToken,
                pairingPin,
                deviceName: 'Test Phone'
            }
        });
        assert.equal(expiredRes.status, 401);
        assert.match(expiredRes.body.message, /expired/i);
    } finally {
        Date.now = realNow;
    }

    // 3. Pair successfully and test single-use token rejection
    const { pairingData: freshData, pairingPin: freshPin, accessToken } = await pairAndGetToken();

    const reuseRes = await request('POST', '/pair/verify', {
        body: {
            deviceId: freshData.deviceId,
            pairingToken: freshData.pairingToken,
            pairingPin: freshPin,
            deviceName: 'Attacker Phone'
        }
    });
    assert.equal(reuseRes.status, 401);
    assert.match(reuseRes.body.message, /already been used/i);

    // 4. Token grants access to secured endpoints
    const sysInfoRes = await request('GET', '/system/info', {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    assert.equal(sysInfoRes.status, 200);
    assert.equal(sysInfoRes.body.success, true);
    assert.equal(typeof sysInfoRes.body.data.cpu.utilization, 'number');

    // 5. Token revoked on /pair/unpair
    const unpairRes = await request('POST', '/pair/unpair', {
        headers: { Authorization: `Bearer ${accessToken}` },
        body: {}
    });
    assert.equal(unpairRes.status, 200);

    const afterUnpairRes = await request('GET', '/logs', {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    assert.equal(afterUnpairRes.status, 401);

    // 6. Token revoked on /admin/devices/disconnect
    const { accessToken: token2 } = await pairAndGetToken();
    const disconnectRes = await request('POST', '/admin/devices/disconnect', {
        headers: { Authorization: `Bearer ${token2}` },
        body: {}
    });
    assert.equal(disconnectRes.status, 200);

    const afterDisconnectRes = await request('GET', '/admin/devices', {
        headers: { Authorization: `Bearer ${token2}` }
    });
    assert.equal(afterDisconnectRes.status, 401);

    // 7. 24-hour Bearer token expiration
    const { accessToken: token3 } = await pairAndGetToken();
    try {
        Date.now = () => realNow() + (24 * 60 * 60 * 1000) + 1000;
        const expiredAuthRes = await request('GET', '/logs', {
            headers: { Authorization: `Bearer ${token3}` }
        });
        assert.equal(expiredAuthRes.status, 401);
        assert.match(expiredAuthRes.body.message, /expired/i);
    } finally {
        Date.now = realNow;
    }
});

test('Request validation and malformed JSON handling', async () => {
    const { accessToken } = await pairAndGetToken();
    const auth = { Authorization: `Bearer ${accessToken}` };

    const badJson = await request('POST', '/system', {
        headers: auth,
        rawBody: '{"command": "lock"'
    });
    assert.equal(badJson.status, 400);
    assert.match(badJson.body.message, /Invalid JSON/i);

    const badSys = await request('POST', '/system', {
        headers: auth,
        body: { command: 'format_disk' }
    });
    assert.equal(badSys.status, 400);

    const badApp = await request('POST', '/application', {
        headers: auth,
        body: { action: 'open', application: 'powershell.exe; calc' }
    });
    assert.equal(badApp.status, 400);

    // Closing untracked app should return 409 (never blind taskkill /IM)
    for (const appName of ['chrome', 'edge', 'firefox', 'notepad', 'vscode', 'calculator']) {
        assert.ok(appService.DISPLAY_NAMES[appName]);
    }
    const closeToken = await issueConfirmToken(accessToken, 'application.close', {
        action: 'close',
        application: 'notepad'
    });
    const closeUntracked = await request('POST', '/application', {
        headers: { ...auth, 'X-ADC-Confirm-Token': closeToken },
        body: { action: 'close', application: 'notepad' }
    });
    assert.equal(closeUntracked.status, 409);

    const badSettings = await request('PUT', '/admin/settings', {
        headers: auth,
        body: { logRetention: 'not-a-number' }
    });
    assert.equal(badSettings.status, 400);

    const badLimit = await request('GET', '/logs?limit=abc', { headers: auth });
    assert.equal(badLimit.status, 400);
});

test('Keyboard & Mouse input: modifiers, combinations, drag, scroll, relative move', async () => {
    const { accessToken } = await pairAndGetToken();
    const auth = { Authorization: `Bearer ${accessToken}` };

    nutEvents.length = 0;

    // Type text
    const typeRes = await request('POST', '/input/keyboard/type', {
        headers: auth,
        body: { text: 'Hello' }
    });
    assert.equal(typeRes.status, 200);

    // Key with modifiers
    const keyModRes = await request('POST', '/input/keyboard/press', {
        headers: auth,
        body: { key: 'c', modifiers: ['ctrl'] }
    });
    assert.equal(keyModRes.status, 200);

    // Combination given out of order ['c', 'ctrl'] should press ctrl before c, and release c before ctrl
    nutEvents.length = 0;
    const comboRes = await request('POST', '/input/keyboard/combination', {
        headers: auth,
        body: { keys: ['c', 'ctrl'] }
    });
    assert.equal(comboRes.status, 200);
    assert.deepEqual(nutEvents, [
        ['keyDown', realNut.Key.LeftControl],
        ['keyDown', realNut.Key.C],
        ['keyUp', realNut.Key.C],
        ['keyUp', realNut.Key.LeftControl]
    ]);

    // Simulated failure mid-combo MUST still release held modifiers!
    nutEvents.length = 0;
    nutFailOnPressKey = true;
    const failComboRes = await request('POST', '/input/keyboard/combination', {
        headers: auth,
        body: { keys: ['ctrl', 'c'] }
    });
    nutFailOnPressKey = false;
    assert.equal(failComboRes.status, 400);
    assert.ok(
        nutEvents.some(e => e[0] === 'keyUp' && e[1] === realNut.Key.LeftControl),
        'Held modifier must be released in finally on failure'
    );

    // Relative mouse move
    currentMousePos = { x: 100, y: 200 };
    const moveRel = await request('POST', '/input/mouse/move', {
        headers: auth,
        body: { dx: 25, dy: -50 }
    });
    assert.equal(moveRel.status, 200);
    assert.equal(moveRel.body.data.x, 125);
    assert.equal(moveRel.body.data.y, 150);

    // Mouse drag & release safety on error
    nutEvents.length = 0;
    const dragRes = await request('POST', '/input/mouse/drag', {
        headers: auth,
        body: { fromX: 10, fromY: 20, toX: 110, toY: 120, button: 'left' }
    });
    assert.equal(dragRes.status, 200);
    assert.equal(nutEvents[nutEvents.length - 1][0], 'mouseUp');

    nutEvents.length = 0;
    nutFailOnDragMove = true;
    const failDrag = await request('POST', '/input/mouse/drag', {
        headers: auth,
        body: { toX: 200, toY: 200 }
    });
    nutFailOnDragMove = false;
    assert.equal(failDrag.status, 400);
    assert.equal(nutEvents[nutEvents.length - 1][0], 'mouseUp');

    // Mouse scroll (up/down/left/right)
    nutEvents.length = 0;
    const scrollUp = await request('POST', '/input/mouse/scroll', {
        headers: auth,
        body: { amount: -4 }
    });
    assert.equal(scrollUp.status, 200);
    assert.deepEqual(nutEvents, [['scrollUp', 4]]);

    nutEvents.length = 0;
    const scrollRight = await request('POST', '/input/mouse/scroll', {
        headers: auth,
        body: { amount: 3, direction: 'right' }
    });
    assert.equal(scrollRight.status, 200);
    assert.deepEqual(nutEvents, [['scrollRight', 3]]);
});

test('File operations and path traversal / unauthorized file access prevention', async () => {
    const { accessToken } = await pairAndGetToken();
    const auth = { Authorization: `Bearer ${accessToken}` };

    // Traversal & dangerous paths must be rejected
    const badPaths = [
        '..\\..\\Windows',
        'C:\\Users\\..\\Windows',
        '\\\\localhost\\C$\\Windows',
        '\\\\.\\C:\\',
        'C:\\temp\\file.txt:ads',
        path.join(tempDataDir, 'adc.sqlite'),
        path.resolve(__dirname, '../src/config/device-identity.json')
    ];

    for (const badPath of badPaths) {
        const res = await request(
            'GET',
            `/files/list?path=${encodeURIComponent(badPath)}`,
            { headers: auth }
        );
        assert.ok(
            res.status === 400 || res.status === 403,
            `Expected 400/403 for ${badPath}, got ${res.status}`
        );
    }

    // Protected OS folder write/delete blocked
    const delWin = await request('DELETE', '/files/item', {
        headers: auth,
        body: { path: 'C:\\Windows' }
    });
    assert.equal(delWin.status, 403);

    // Full CRUD inside an approved allowlisted directory
    const workDir = fs.mkdtempSync(path.join(allowedFilesRoot, 'adc-files-test-'));
    try {
        const drivesRes = await request('GET', '/files/drives', { headers: auth });
        assert.equal(drivesRes.status, 200);
        assert.ok(Array.isArray(drivesRes.body.data.drives) && drivesRes.body.data.drives.length > 0);

        const mkdirRes = await request('POST', '/files/folder', {
            headers: auth,
            body: { path: workDir, name: 'TestFolder' }
        });
        assert.equal(mkdirRes.status, 201);
        const createdFolder = mkdirRes.body.data.path;

        // Invalid folder name with traversal/reserved name
        const badMkdir = await request('POST', '/files/folder', {
            headers: auth,
            body: { path: workDir, name: 'CON' }
        });
        assert.equal(badMkdir.status, 400);

        const listRes = await request(
            'GET',
            `/files/list?path=${encodeURIComponent(workDir)}`,
            { headers: auth }
        );
        assert.equal(listRes.status, 200);
        assert.equal(listRes.body.data.items.length, 1);
        assert.equal(listRes.body.data.items[0].name, 'TestFolder');

        // Rename folder
        const renameRes = await request('POST', '/files/rename', {
            headers: auth,
            body: { path: createdFolder, newName: 'RenamedFolder' }
        });
        assert.equal(renameRes.status, 200);
        const renamedFolder = renameRes.body.data.path;
        assert.ok(fs.existsSync(renamedFolder));

        // Put a file inside and delete folder (requires bound confirmation)
        fs.writeFileSync(path.join(renamedFolder, 'sample.txt'), 'hello');
        const delConfirm = await issueConfirmToken(accessToken, 'files.delete', { path: renamedFolder });
        const delRes = await request('DELETE', '/files/item', {
            headers: { ...auth, 'X-ADC-Confirm-Token': delConfirm },
            body: { path: renamedFolder }
        });
        assert.equal(delRes.status, 200);
        assert.equal(fs.existsSync(renamedFolder), false);
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
    }
});

test('SQLite command history supports positional and object inputs and persists logs', async () => {
    const { accessToken } = await pairAndGetToken();
    const auth = { Authorization: `Bearer ${accessToken}` };

    dbService.clearCommandHistory();
    dbService.addCommandHistory('system', 'lock', 'success', 'Locked');
    dbService.addCommandHistory({ commandType: 'file', command: 'open:test', status: 'success', message: 'Opened' });

    const logsRes = await request('GET', '/logs?limit=10', { headers: auth });
    assert.equal(logsRes.status, 200);
    assert.equal(logsRes.body.data.logs.length, 2);
});

test('Local route rejects spoofed forwarded remote requests without Bearer token', async () => {
    authService.revokeAuthentication();

    const spoofed = await request('POST', '/local/system', {
        headers: { 'X-Forwarded-For': '192.168.1.50' },
        body: { command: 'lock' }
    });
    assert.equal(spoofed.status, 403);
});

test('Temp cleanup handles files and skips symlinks safely', async () => {
    const { accessToken } = await pairAndGetToken();
    const auth = { Authorization: `Bearer ${accessToken}` };

    const prevTemp = process.env.TEMP;
    const prevTmp = process.env.TMP;
    const prevWindir = process.env.WINDIR;
    const prevSysRoot = process.env.SystemRoot;

    const fakeTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-temp-clean-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-outside-'));
    const outsideSecret = path.join(outsideDir, 'keep.txt');
    fs.writeFileSync(outsideSecret, 'do-not-delete');

    const tempFile = path.join(fakeTempRoot, 'stale.tmp');
    fs.writeFileSync(tempFile, '123456');

    const symlinkDir = path.join(fakeTempRoot, 'escape-link');
    try {
        fs.symlinkSync(outsideDir, symlinkDir, 'junction');
    } catch {
        // Symlink creation may require privilege in some environments; test still proceeds.
    }

    process.env.TEMP = fakeTempRoot;
    process.env.TMP = fakeTempRoot.toLowerCase(); // Also verifies case-insensitive deduplication
    process.env.WINDIR = fakeTempRoot; // <WINDIR>\Temp does not exist, skipped cleanly
    delete process.env.SystemRoot;

    try {
        // A phone needs a server-issued confirmation token for temp cleanup.
        const unconfirmed = await request('POST', '/system/cleanup-temp', { headers: auth, body: {} });
        assert.equal(unconfirmed.status, 403);
        assert.equal(fs.existsSync(tempFile), true);

        const wrongOperation = await issueConfirmToken(accessToken, 'logs.clear', {});
        const mismatched = await request('POST', '/system/cleanup-temp', {
            headers: { ...auth, 'X-ADC-Confirm-Token': wrongOperation },
            body: {}
        });
        assert.equal(mismatched.status, 403);
        assert.equal(fs.existsSync(tempFile), true);

        const confirmToken = await issueConfirmToken(accessToken, 'system.cleanup_temp', {});
        const res = await request('POST', '/system/cleanup-temp', {
            headers: { ...auth, 'X-ADC-Confirm-Token': confirmToken },
            body: {}
        });
        assert.equal(res.status, 200);
        assert.equal(res.body.success, true);
        assert.equal(res.body.data.directoriesChecked, 1);
        assert.equal(res.body.data.filesRemoved, 1);
        assert.equal(fs.existsSync(tempFile), false);
        assert.equal(fs.existsSync(outsideSecret), true);
    } finally {
        process.env.TEMP = prevTemp;
        process.env.TMP = prevTmp;
        process.env.WINDIR = prevWindir;
        process.env.SystemRoot = prevSysRoot;
        fs.rmSync(fakeTempRoot, { recursive: true, force: true });
        fs.rmSync(outsideDir, { recursive: true, force: true });
    }
});

test('LAN-only guard, CORS origin check, secret redaction, prototype-pollution guard, and rate limiting', async () => {
    // 1. LAN IP and CORS origin checks
    assert.equal(isLoopbackIp('127.0.0.1'), true);
    assert.equal(isLoopbackIp('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateLanIp('192.168.1.42'), true);
    assert.equal(isPrivateLanIp('10.10.0.5'), true);
    assert.equal(isPrivateLanIp('172.16.5.4'), true);
    assert.equal(isPrivateLanIp('8.8.8.8'), false);
    assert.equal(isPrivateLanIp('172.32.0.1'), false);

    assert.equal(isAllowedCorsOrigin('http://localhost:4200'), true);
    assert.equal(isAllowedCorsOrigin('capacitor://localhost'), true);
    assert.equal(isAllowedCorsOrigin('http://192.168.1.10:5000'), true);
    assert.equal(isAllowedCorsOrigin('https://evil.example.com'), false);

    // 2. Proxy forwarding headers rejected in LAN-only mode
    const proxyRes = await request('GET', '/health', {
        headers: { 'X-Forwarded-For': '8.8.8.8' }
    });
    assert.equal(proxyRes.status, 403);

    // 3. Secret redaction masks tokens
    const sampleToken = 'a'.repeat(64);
    const redacted = redactSensitive(`Authorization: Bearer ${sampleToken} pairingToken=12345`);
    assert.equal(redacted.includes(sampleToken), false);
    assert.equal(redacted.includes('12345'), false);

    // 4. Prototype-pollution key rejected
    const protoRes = await request('POST', '/pair/verify', {
        rawBody: '{"deviceId":"d1","pairingToken":"t1","__proto__":{"polluted":true}}'
    });
    assert.equal(protoRes.status, 400);

    // 5. Rate limiting on /pair/verify
    resetAllRateLimiters();
    try {
        let lastStatus = 0;
        let retryAfter = null;
        for (let i = 0; i < 12; i++) {
            const res = await request('POST', '/pair/verify', {
                body: { deviceId: 'bad', pairingToken: 'bad' }
            });
            lastStatus = res.status;
            retryAfter = res.headers['retry-after'];
        }
        assert.equal(lastStatus, 429);
        assert.ok(Number(retryAfter) >= 1);
    } finally {
        resetAllRateLimiters();
        dbService.resetPairingAttempts();
    }
});

test('Paired device data, device identity, and auth session survive restart/update', async () => {
    const identityBefore = deviceConfig.getDeviceIdentity();
    const { accessToken } = await pairAndGetToken();

    // Simulate agent crash/restart: close SQLite and reopen
    dbService.closeDatabase();
    dbService.initializeDatabase();
    const restored = authService.initializeAuthSession();

    assert.ok(restored);
    assert.equal(deviceConfig.getDeviceIdentity().deviceId, identityBefore.deviceId);

    const sysRes = await request('GET', '/system/info', {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    assert.equal(sysRes.status, 200);
});

test('Token hashing, DPAPI sealing, token rotation, and idle timeout enforcement', async () => {
    // 1. DPAPI seals and unseals secrets on Windows
    const sealed = dpapiUtil.protectSecret('super-secret-value');
    if (process.platform === 'win32') {
        assert.ok(sealed.startsWith('dpapi:v1:'));
    }
    assert.equal(dpapiUtil.unprotectSecret(sealed), 'super-secret-value');

    // 2. SQLite auth_sessions stores only token_hash, never raw accessToken
    const { accessToken } = await pairAndGetToken();
    const conn = dbService.initializeDatabase();
    const cols = conn.prepare('PRAGMA table_info(auth_sessions)').all().map(c => c.name);
    assert.equal(cols.includes('access_token'), false);
    assert.equal(cols.includes('token_hash'), true);

    const row = conn.prepare('SELECT token_hash AS tokenHash FROM auth_sessions LIMIT 1').get();
    assert.ok(row && row.tokenHash);
    assert.notEqual(row.tokenHash, accessToken);

    // 3. Token rotation via POST /pair/refresh invalidates old token immediately
    const refreshRes = await request('POST', '/pair/refresh', {
        headers: { Authorization: `Bearer ${accessToken}` },
        body: {}
    });
    assert.equal(refreshRes.status, 200);
    const rotatedToken = refreshRes.body.data.authentication.accessToken;
    assert.ok(rotatedToken && rotatedToken !== accessToken);

    const oldRejected = await request('GET', '/logs', {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    assert.equal(oldRejected.status, 401);

    const newAccepted = await request('GET', '/logs', {
        headers: { Authorization: `Bearer ${rotatedToken}` }
    });
    assert.equal(newAccepted.status, 200);

    // 4. Idle timeout expires stale session
    const realNow = Date.now;
    try {
        Date.now = () => realNow() + authService.IDLE_TIMEOUT_MS + 1000;
        const idleExpired = await request('GET', '/logs', {
            headers: { Authorization: `Bearer ${rotatedToken}` }
        });
        assert.equal(idleExpired.status, 401);
        assert.match(idleExpired.body.message, /expired/i);
    } finally {
        Date.now = realNow;
    }
});

test('QR-only pairing (default): wrong or reused tokens are rejected and still lead to the lockout', async () => {
    resetAllRateLimiters();
    dbService.resetPairingAttempts();

    try {
        const pairRes = await request('POST', '/pair', { body: {} });
        assert.equal(pairRes.status, 200);
        const { pairingData } = pairRes.body.data;

        const ok = await request('POST', '/pair/verify', {
            body: { deviceId: pairingData.deviceId, pairingToken: pairingData.pairingToken, deviceName: 'QR Phone' }
        });
        assert.equal(ok.status, 200);

        // The same QR code cannot be used twice.
        const reused = await request('POST', '/pair/verify', {
            body: { deviceId: pairingData.deviceId, pairingToken: pairingData.pairingToken, deviceName: 'Copy Phone' }
        });
        assert.equal(reused.status, 401);

        const fresh = await request('POST', '/pair', { body: {} });
        const freshData = fresh.body.data.pairingData;
        for (let i = 0; i < 4; i++) {
            const guess = await request('POST', '/pair/verify', {
                body: { deviceId: freshData.deviceId, pairingToken: 'f'.repeat(48), deviceName: 'Guess Phone' }
            });
            assert.ok(guess.status === 401 || guess.status === 429);
        }

        // Even the correct token is refused while locked out.
        resetAllRateLimiters();
        const locked = await request('POST', '/pair/verify', {
            body: { deviceId: freshData.deviceId, pairingToken: freshData.pairingToken, deviceName: 'Locked Phone' }
        });
        assert.equal(locked.status, 429);
    } finally {
        resetAllRateLimiters();
        dbService.resetPairingAttempts();
    }
});

test('Pairing PIN (opt-in with ADC_PAIRING_REQUIRE_PIN=true) verification and persistent brute-force lockout', async () => {
    resetAllRateLimiters();
    dbService.resetPairingAttempts();
    process.env.ADC_PAIRING_REQUIRE_PIN = 'true';

    try {
        const pairRes = await request('POST', '/pair', { body: {} });
        assert.equal(pairRes.status, 200);
        const { pairingData } = pairRes.body.data;
        assert.match(String(pairRes.body.data.pairingPin), /^\d{6}$/);
        assert.equal(pairingData.pinRequired, true);

        // Missing PIN rejected
        const missingPin = await request('POST', '/pair/verify', {
            body: {
                deviceId: pairingData.deviceId,
                pairingToken: pairingData.pairingToken,
                deviceName: 'No Pin Phone'
            }
        });
        assert.equal(missingPin.status, 401);

        // Wrong PIN rejected and after 5 total failures triggers persistent 429 lockout
        for (let i = 0; i < 4; i++) {
            const wrongPin = await request('POST', '/pair/verify', {
                body: {
                    deviceId: pairingData.deviceId,
                    pairingToken: pairingData.pairingToken,
                    pairingPin: '000000',
                    deviceName: 'Bad Pin Phone'
                }
            });
            assert.ok(wrongPin.status === 401 || wrongPin.status === 429);
        }

        // Clear in-memory rate limiters; SQLite lockout MUST still block the 6th attempt
        resetAllRateLimiters();
        const lockedRes = await request('POST', '/pair/verify', {
            body: {
                deviceId: pairingData.deviceId,
                pairingToken: pairingData.pairingToken,
                pairingPin: pairRes.body.data.pairingPin,
                deviceName: 'Locked Phone'
            }
        });
        assert.equal(lockedRes.status, 429);
        assert.ok(Number(lockedRes.headers['retry-after']) >= 1);
    } finally {
        delete process.env.ADC_PAIRING_REQUIRE_PIN;
        resetAllRateLimiters();
        dbService.resetPairingAttempts();
    }
});

test('File allowlist, sensitive-file protection, and symlink/junction escape defense', async () => {
    const { accessToken } = await pairAndGetToken();
    const auth = { Authorization: `Bearer ${accessToken}` };

    const rootsRes = await request('GET', '/files/allowed-roots', { headers: auth });
    assert.equal(rootsRes.status, 200);
    assert.ok(Array.isArray(rootsRes.body.data.roots) && rootsRes.body.data.roots.length >= 1);

    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-outside-files-'));
    const subAllowed = fs.mkdtempSync(path.join(allowedFilesRoot, 'adc-sub-'));
    try {
        // 1. Directory outside allowlist is blocked (403)
        const outsideRes = await request(
            'GET',
            `/files/list?path=${encodeURIComponent(outsideDir)}`,
            { headers: auth }
        );
        assert.equal(outsideRes.status, 403);

        // 2. Sensitive credential/env files inside allowed root are hidden & blocked
        const envPath = path.join(subAllowed, '.env');
        const keyPath = path.join(subAllowed, 'id_rsa');
        const normalPath = path.join(subAllowed, 'notes.txt');
        fs.writeFileSync(envPath, 'SECRET=123');
        fs.writeFileSync(keyPath, 'PRIVATE KEY');
        fs.writeFileSync(normalPath, 'hello');

        const listRes = await request(
            'GET',
            `/files/list?path=${encodeURIComponent(subAllowed)}`,
            { headers: auth }
        );
        assert.equal(listRes.status, 200);
        const names = listRes.body.data.items.map(i => i.name);
        assert.deepEqual(names, ['notes.txt']);

        const openEnvRes = await request('POST', '/files/open', {
            headers: auth,
            body: { path: envPath }
        });
        assert.equal(openEnvRes.status, 403);

        // 3. Symlink / junction escape inside allowed root is hidden & blocked
        const secretOutside = path.join(outsideDir, 'outside-secret.txt');
        fs.writeFileSync(secretOutside, 'secret');
        const escapeLink = path.join(subAllowed, 'escape-junction');
        let createdLink = false;
        try {
            fs.symlinkSync(outsideDir, escapeLink, 'junction');
            createdLink = true;
        } catch {
            // Skip junction creation if OS denies privilege
        }

        if (createdLink) {
            const listAfterLink = await request(
                'GET',
                `/files/list?path=${encodeURIComponent(subAllowed)}`,
                { headers: auth }
            );
            assert.equal(listAfterLink.status, 200);
            assert.equal(listAfterLink.body.data.items.some(i => i.name === 'escape-junction'), false);

            const traverseViaLink = await request(
                'GET',
                `/files/list?path=${encodeURIComponent(escapeLink)}`,
                { headers: auth }
            );
            assert.equal(traverseViaLink.status, 403);
        }
    } finally {
        fs.rmSync(outsideDir, { recursive: true, force: true });
        fs.rmSync(subAllowed, { recursive: true, force: true });
    }
});

test('Server-bound confirmation enforces single-use, session binding, args binding, and expiry', async () => {
    const { accessToken: tokenA } = await pairAndGetToken();
    const authA = { Authorization: `Bearer ${tokenA}` };

    const workDir = fs.mkdtempSync(path.join(allowedFilesRoot, 'adc-confirm-'));
    const fileA = path.join(workDir, 'a.txt');
    const fileB = path.join(workDir, 'b.txt');
    fs.writeFileSync(fileA, 'a');
    fs.writeFileSync(fileB, 'b');

    try {
        // 1. Missing confirmation token rejected on CRITICAL/HIGH operations
        const noConfirmSys = await request('POST', '/system', {
            headers: authA,
            body: { command: 'lock' }
        });
        assert.equal(noConfirmSys.status, 403);

        const noConfirmDel = await request('DELETE', '/files/item', {
            headers: authA,
            body: { path: fileA }
        });
        assert.equal(noConfirmDel.status, 403);

        const noConfirmLogs = await request('DELETE', '/logs', { headers: authA });
        assert.equal(noConfirmLogs.status, 403);

        // 2. Token bound to fileA cannot delete fileB (args mismatch -> 403)
        const confirmFileA = await issueConfirmToken(tokenA, 'files.delete', { path: fileA });
        const wrongFileRes = await request('DELETE', '/files/item', {
            headers: { ...authA, 'X-ADC-Confirm-Token': confirmFileA },
            body: { path: fileB }
        });
        assert.equal(wrongFileRes.status, 403);
        assert.equal(fs.existsSync(fileB), true);

        // 3. Valid token deletes fileA once, replay is rejected (403)
        const deleteARes = await request('DELETE', '/files/item', {
            headers: { ...authA, 'X-ADC-Confirm-Token': confirmFileA },
            body: { path: fileA }
        });
        assert.equal(deleteARes.status, 200);
        assert.equal(fs.existsSync(fileA), false);

        fs.writeFileSync(fileA, 'recreated');
        const replayRes = await request('DELETE', '/files/item', {
            headers: { ...authA, 'X-ADC-Confirm-Token': confirmFileA },
            body: { path: fileA }
        });
        assert.equal(replayRes.status, 403);

        // 4. Expired confirmation token rejected
        const confirmLogs = await issueConfirmToken(tokenA, 'logs.clear', {});
        const realNow = Date.now;
        try {
            Date.now = () => realNow() + (2 * 60 * 1000);
            const expiredConfirmRes = await request('DELETE', '/logs', {
                headers: { ...authA, 'X-ADC-Confirm-Token': confirmLogs }
            });
            assert.equal(expiredConfirmRes.status, 403);
        } finally {
            Date.now = realNow;
        }

        // 5. Confirmation token from Session A cannot be used by Session B
        const confirmLogsA = await issueConfirmToken(tokenA, 'logs.clear', {});
        const { accessToken: tokenB } = await pairAndGetToken();
        const crossSessionRes = await request('DELETE', '/logs', {
            headers: { Authorization: `Bearer ${tokenB}`, 'X-ADC-Confirm-Token': confirmLogsA }
        });
        assert.equal(crossSessionRes.status, 403);
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
    }
});

test('TLS production enforcement and automatic SQLite history secret redaction', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevAllowInsecure = process.env.ADC_ALLOW_INSECURE_HTTP;
    const prevCert = process.env.ADC_TLS_CERT_PATH;
    const prevKey = process.env.ADC_TLS_KEY_PATH;

    try {
        process.env.NODE_ENV = 'production';
        delete process.env.ADC_ALLOW_INSECURE_HTTP;
        delete process.env.ADC_TLS_CERT_PATH;
        delete process.env.ADC_TLS_KEY_PATH;

        assert.throws(
            () => tlsUtil.resolveTlsConfiguration({ enforceProductionTls: true }),
            /TLS certificate and key are required in production/i
        );
    } finally {
        if (prevEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevEnv;
        if (prevAllowInsecure === undefined) delete process.env.ADC_ALLOW_INSECURE_HTTP; else process.env.ADC_ALLOW_INSECURE_HTTP = prevAllowInsecure;
        if (prevCert === undefined) delete process.env.ADC_TLS_CERT_PATH; else process.env.ADC_TLS_CERT_PATH = prevCert;
        if (prevKey === undefined) delete process.env.ADC_TLS_KEY_PATH; else process.env.ADC_TLS_KEY_PATH = prevKey;
    }

    // Automatic SQLite command_history redaction
    dbService.clearCommandHistory();
    dbService.addCommandHistory(
        'system',
        'Authorization: Bearer secret-jwt-token-xyz password=mySecret123',
        'failed',
        '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY----- cookie=sid=99999'
    );
    const logs = dbService.getCommandHistory(5);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].command.includes('secret-jwt-token-xyz'), false);
    assert.equal(logs[0].command.includes('mySecret123'), false);
    assert.equal(logs[0].message.includes('-----BEGIN PRIVATE KEY-----'), false);
    assert.equal(logs[0].message.includes('99999'), false);
});

test('Database v1 -> v2 migration purges legacy plaintext tokens safely', async () => {
    const { DatabaseSync } = require('node:sqlite');
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-mig-test-'));
    const prevDataDir = process.env.ADC_DATA_DIR;

    try {
        const dbPath = path.join(migDir, 'adc.sqlite');
        const legacyDb = new DatabaseSync(dbPath);
        legacyDb.exec(`
            CREATE TABLE paired_devices (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                device_id TEXT NOT NULL UNIQUE,
                device_name TEXT NOT NULL,
                paired_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'connected'
            );
            CREATE TABLE auth_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                access_token TEXT NOT NULL UNIQUE,
                device_id TEXT NOT NULL,
                device_name TEXT NOT NULL,
                issued_at TEXT NOT NULL,
                expires_at TEXT NOT NULL
            );
            CREATE TABLE command_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                command_type TEXT NOT NULL,
                command TEXT NOT NULL,
                status TEXT NOT NULL,
                message TEXT,
                created_at TEXT NOT NULL
            );
            CREATE TABLE app_settings (
                key TEXT PRIMARY KEY,
                value TEXT
            );
            PRAGMA user_version = 1;
        `);
        legacyDb.prepare(
            `INSERT INTO paired_devices (device_id, device_name, paired_at, last_seen_at, status) VALUES (?, ?, ?, ?, 'connected')`
        ).run('legacy-dev-1', 'Old Phone', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
        legacyDb.prepare(
            `INSERT INTO auth_sessions (access_token, device_id, device_name, issued_at, expires_at) VALUES (?, ?, ?, ?, ?)`
        ).run('plaintext-legacy-token', 'legacy-dev-1', 'Old Phone', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');
        legacyDb.close();

        // Run migration in isolated subprocess using database.service.js
        const { execFileSync } = require('child_process');
        const checkScript = `
            const db = require('./src/services/database.service');
            const conn = db.initializeDatabase();
            const ver = conn.prepare('PRAGMA user_version').get().user_version;
            const cols = conn.prepare('PRAGMA table_info(auth_sessions)').all().map(c => c.name);
            const sessions = conn.prepare('SELECT COUNT(*) AS cnt FROM auth_sessions').get().cnt;
            const dev = db.getPairedDeviceById('legacy-dev-1');
            console.log(JSON.stringify({ ver, cols, sessions, devStatus: dev.status }));
            db.closeDatabase();
        `;
        const out = execFileSync(process.execPath, ['-e', checkScript], {
            cwd: path.resolve(__dirname, '..'),
            env: { ...process.env, ADC_DATA_DIR: migDir },
            encoding: 'utf8'
        }).trim().split('\n').pop();

        const summary = JSON.parse(out);
        assert.equal(summary.ver, 2);
        assert.equal(summary.cols.includes('access_token'), false);
        assert.equal(summary.cols.includes('token_hash'), true);
        assert.equal(summary.sessions, 0);
        assert.equal(summary.devStatus, 'disconnected');
    } finally {
        if (prevDataDir === undefined) delete process.env.ADC_DATA_DIR; else process.env.ADC_DATA_DIR = prevDataDir;
        fs.rmSync(migDir, { recursive: true, force: true });
    }
});

test('HTTPS TLS startup, SHA-256 fingerprint pinning verification, and rotation detection', async () => {
    const https = require('node:https');
    const { execFileSync } = require('child_process');
    const opensslPath = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
    if (!fs.existsSync(opensslPath)) {
        return;
    }

    const tlsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-tls-test-'));
    const cert1 = path.join(tlsDir, 'cert1.crt');
    const key1 = path.join(tlsDir, 'key1.key');
    const cert2 = path.join(tlsDir, 'cert2.crt');
    const key2 = path.join(tlsDir, 'key2.key');

    const prevCert = process.env.ADC_TLS_CERT_PATH;
    const prevKey = process.env.ADC_TLS_KEY_PATH;

    try {
        for (const [keyOut, certOut] of [[key1, cert1], [key2, cert2]]) {
            execFileSync(opensslPath, [
                'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                '-keyout', keyOut, '-out', certOut,
                '-days', '7', '-subj', '/CN=127.0.0.1'
            ], { windowsHide: true, stdio: 'ignore' });
        }

        process.env.ADC_TLS_CERT_PATH = cert1;
        process.env.ADC_TLS_KEY_PATH = key1;

        const tlsCfg = tlsUtil.resolveTlsConfiguration({ enforceProductionTls: true });
        assert.equal(tlsCfg.enabled, true);
        assert.equal(tlsCfg.protocol, 'https');
        assert.match(tlsCfg.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);

        const wrongFp = tlsUtil.getCertFingerprintSha256(fs.readFileSync(cert2));
        assert.notEqual(tlsCfg.fingerprint, wrongFp);

        const tlsServer = https.createServer(tlsCfg.options, app);
        await new Promise((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
        const { port } = tlsServer.address();

        try {
            // 1. Pinned fingerprint verification succeeds
            const okRes = await new Promise((resolve, reject) => {
                const req = https.request({
                    host: '127.0.0.1',
                    port,
                    path: '/health',
                    method: 'GET',
                    agent: false,
                    ca: fs.readFileSync(cert1),
                    checkServerIdentity: (_host, peerCert) => {
                        const actual = peerCert.fingerprint256;
                        if (actual !== tlsCfg.fingerprint) {
                            return new Error('CERT_MISMATCH');
                        }
                        return undefined;
                    }
                }, (res) => {
                    let body = '';
                    res.on('data', c => { body += c; });
                    res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
                });
                req.on('error', reject);
                req.end();
            });
            assert.equal(okRes.status, 200);
            assert.equal(okRes.body.success, true);

            // 2. Rotated/mismatched fingerprint rejects before HTTP completes
            await assert.rejects(() => new Promise((resolve, reject) => {
                const req = https.request({
                    host: '127.0.0.1',
                    port,
                    path: '/health',
                    method: 'GET',
                    agent: false,
                    ca: fs.readFileSync(cert1),
                    checkServerIdentity: (_host, peerCert) => {
                        if (peerCert.fingerprint256 !== wrongFp) {
                            return new Error('CERT_MISMATCH');
                        }
                        return undefined;
                    }
                }, (res) => resolve(res.statusCode));
                req.on('error', reject);
                req.end();
            }), /CERT_MISMATCH/);
        } finally {
            await new Promise((resolve) => tlsServer.close(resolve));
        }
    } finally {
        if (prevCert === undefined) delete process.env.ADC_TLS_CERT_PATH; else process.env.ADC_TLS_CERT_PATH = prevCert;
        if (prevKey === undefined) delete process.env.ADC_TLS_KEY_PATH; else process.env.ADC_TLS_KEY_PATH = prevKey;
        fs.rmSync(tlsDir, { recursive: true, force: true });
    }
});

test('Recursive folder delete containing junction leaves outside files untouched', async () => {
    const { accessToken } = await pairAndGetToken();
    const auth = { Authorization: `Bearer ${accessToken}` };

    const workDir = fs.mkdtempSync(path.join(allowedFilesRoot, 'adc-junction-del-'));
    const targetDir = path.join(workDir, 'folder-with-link');
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-junction-target-'));
    const outsideFile = path.join(outsideDir, 'precious.txt');

    fs.mkdirSync(targetDir);
    fs.writeFileSync(path.join(targetDir, 'inside.txt'), 'inside');
    fs.writeFileSync(outsideFile, 'must-survive');

    let linkCreated = false;
    try {
        fs.symlinkSync(outsideDir, path.join(targetDir, 'link-out'), 'junction');
        linkCreated = true;
    } catch {
        // Ignore if junction privilege not granted
    }

    try {
        if (linkCreated) {
            const confirmToken = await issueConfirmToken(accessToken, 'files.delete', { path: targetDir });
            const delRes = await request('DELETE', '/files/item', {
                headers: { ...auth, 'X-ADC-Confirm-Token': confirmToken },
                body: { path: targetDir }
            });
            assert.equal(delRes.status, 200);
            assert.equal(fs.existsSync(targetDir), false);
            assert.equal(fs.existsSync(outsideFile), true);
            assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'must-survive');
        }
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
        fs.rmSync(outsideDir, { recursive: true, force: true });
    }
});

test('Device-scoped revocation disconnects target controller without revoking other controllers', async () => {
    dbService.savePairedDevice({ deviceId: 'ctrl-a', deviceName: 'Phone A', pairedAt: new Date().toISOString() });
    dbService.savePairedDevice({ deviceId: 'ctrl-b', deviceName: 'Phone B', pairedAt: new Date().toISOString() });

    const sessA = authService.createAuthenticationSession({ deviceId: 'ctrl-a', deviceName: 'Phone A' });
    const sessB = authService.createAuthenticationSession({ deviceId: 'ctrl-b', deviceName: 'Phone B' });

    const listRes = await request('GET', '/admin/devices', {
        headers: { Authorization: `Bearer ${sessB.accessToken}` }
    });
    assert.equal(listRes.status, 200);
    assert.ok(listRes.body.data.devices.length >= 2);

    // Revoke only ctrl-a
    const discRes = await request('POST', '/admin/devices/disconnect', {
        headers: { Authorization: `Bearer ${sessB.accessToken}` },
        body: { deviceId: 'ctrl-a' }
    });
    assert.equal(discRes.status, 200);

    // ctrl-a is rejected (401), ctrl-b remains valid (200)
    const aAfter = await request('GET', '/system/info', {
        headers: { Authorization: `Bearer ${sessA.accessToken}` }
    });
    assert.equal(aAfter.status, 401);

    const bAfter = await request('GET', '/system/info', {
        headers: { Authorization: `Bearer ${sessB.accessToken}` }
    });
    assert.equal(bAfter.status, 200);
});

test('QR code advertises the Wi-Fi/Ethernet address, not WSL/Docker/VPN adapters', () => {
    const { getLocalIPAddress } = require('../src/utils/network.util');
    const v4 = (address) => [{ family: 'IPv4', internal: false, address }];
    const interfaces = {
        'vEthernet (WSL (Hyper-V firewall))': v4('172.29.144.1'),
        'vEthernet (Default Switch)': v4('172.20.0.1'),
        'Loopback Pseudo-Interface 1': [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
        'Wi-Fi': v4('10.255.93.146')
    };
    assert.equal(getLocalIPAddress(interfaces, ''), '10.255.93.146');
    assert.equal(getLocalIPAddress({ Ethernet: v4('192.168.1.20'), 'vEthernet (WSL)': v4('172.29.144.1') }, ''), '192.168.1.20');
    // Only a virtual adapter: still better than nothing.
    assert.equal(getLocalIPAddress({ 'vEthernet (WSL)': v4('172.29.144.1') }, ''), '172.29.144.1');
    // Link-local is skipped when a real address exists.
    assert.equal(getLocalIPAddress({ 'Ethernet 2': v4('169.254.10.1'), 'Wi-Fi': v4('192.168.0.5') }, ''), '192.168.0.5');
    // Manual override.
    assert.equal(getLocalIPAddress(interfaces, '192.168.50.7'), '192.168.50.7');
    assert.equal(getLocalIPAddress({}, ''), '127.0.0.1');
});

test('Opening an application first minimizes all windows (opt-out with ADC_MINIMIZE_BEFORE_OPEN=false)', async () => {
    assert.equal(appService.shouldMinimizeBeforeOpen(), true);
    process.env.ADC_MINIMIZE_BEFORE_OPEN = 'false';
    try {
        assert.equal(appService.shouldMinimizeBeforeOpen(), false);
    } finally {
        delete process.env.ADC_MINIMIZE_BEFORE_OPEN;
    }

    const calls = [];
    const ok = await appService.minimizeAllWindows((file, args, options, callback) => {
        calls.push({ file, args, options });
        callback(null, '', '');
    });
    assert.equal(ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, 'powershell.exe');
    assert.ok(calls[0].args.includes('-NoProfile'));
    assert.match(calls[0].args[calls[0].args.length - 1], /Shell\.Application\)\.MinimizeAll\(\)$/);
    assert.equal(calls[0].options.windowsHide, true);

    // A failure to minimize never blocks opening the application.
    assert.equal(await appService.minimizeAllWindows((f, a, o, cb) => cb(new Error('no shell'))), false);
    assert.equal(await appService.minimizeAllWindows(() => { throw new Error('spawn failed'); }), false);
});

test('Every Desktop Agent route in the phone chat command registry exists and requires authentication', async () => {
    const registryPath = path.join(__dirname, '..', '..', '..', 'Mobile_Application', 'ai-desktop-controller',
        'src', 'app', 'services', 'chat', 'command-registry.ts');
    const source = fs.readFileSync(registryPath, 'utf8');
    const routes = new Set();
    for (const match of source.matchAll(/'(GET|POST|PUT|DELETE) (\/[a-z0-9/_-]*)'/g)) {
        routes.add(`${match[1]} ${match[2]}`);
    }
    assert.ok(routes.size >= 20, `expected the registry to list routes, found ${routes.size}`);

    resetAllRateLimiters();
    for (const route of routes) {
        const [method, routePath] = route.split(' ');
        const res = await request(method, routePath, method === 'GET' || method === 'DELETE' ? {} : { body: {} });
        // Unknown routes answer 404; known ones must refuse an unauthenticated phone.
        assert.notEqual(res.status, 404, `${route} does not exist on the Desktop Agent`);
        assert.equal(res.status, 401, `${route} must require authentication (got ${res.status})`);
    }
    resetAllRateLimiters();
});
