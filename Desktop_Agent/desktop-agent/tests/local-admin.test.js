'use strict';

/*
 * Desktop UI local admin sessions + HTTPS-only Desktop UI hosting.
 *
 * Runs the real Express app on an HTTPS listener with a throwaway
 * certificate (Git for Windows OpenSSL, as in backend.test.js) and verifies
 * the server certificate on every request (no rejectUnauthorized:false).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const { execFileSync } = require('node:child_process');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-ui-test-db-'));
const allowedFilesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-ui-allowed-'));
const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-ui-dist-'));
fs.writeFileSync(path.join(uiDir, 'index.html'), '<!doctype html><title>ADC UI test</title><app-root></app-root>');

process.env.ADC_DATA_DIR = tempDataDir;
process.env.ADC_ALLOWED_DIRS = allowedFilesRoot;
process.env.ADC_UI_DIR = uiDir;

// Never inject real OS input from tests.
const nutModulePath = require.resolve('@nut-tree-fork/nut-js');
const realNut = require('@nut-tree-fork/nut-js');
require.cache[nutModulePath] = {
    id: nutModulePath,
    filename: nutModulePath,
    loaded: true,
    exports: {
        ...realNut,
        keyboard: { config: {}, async type() {}, async pressKey() {}, async releaseKey() {} },
        mouse: { config: {}, async setPosition() {}, async getPosition() { return { x: 0, y: 0 }; }, async pressButton() {}, async releaseButton() {}, async scrollUp() {}, async scrollDown() {}, async scrollLeft() {}, async scrollRight() {} }
    }
};

const app = require('../server');
const localAdmin = require('../src/services/local-admin.service');
const authMiddleware = require('../src/middleware/auth.middleware');
const { resetAllRateLimiters } = require('../src/middleware/rate-limit.middleware');

const OPENSSL = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
const tlsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-ui-tls-'));
const certPath = path.join(tlsDir, 'server.crt');
const keyPath = path.join(tlsDir, 'server.key');

let httpsServer;
let httpServer;
let httpsPort;
let httpPort;
let certPem;
const hasOpenSsl = fs.existsSync(OPENSSL);

function httpsRequest(method, urlPath, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const payload = body !== undefined ? JSON.stringify(body) : undefined;
        const req = https.request({
            host: 'localhost',
            port: httpsPort,
            path: urlPath,
            method,
            agent: false,
            ca: certPem, // verify the server certificate and hostname
            headers: {
                ...(payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
                ...headers
            }
        }, (res) => {
            let data = '';
            res.on('data', c => { data += c; });
            res.on('end', () => {
                let parsed = data;
                try { parsed = data ? JSON.parse(data) : null; } catch { /* html */ }
                resolve({ status: res.statusCode, headers: res.headers, body: parsed });
            });
        });
        req.on('error', reject);
        if (payload !== undefined) req.write(payload);
        req.end();
    });
}

function httpRequest(method, urlPath, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const payload = body !== undefined ? JSON.stringify(body) : undefined;
        const req = http.request({
            host: '127.0.0.1', port: httpPort, path: urlPath, method,
            headers: {
                ...(payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
                ...headers
            }
        }, (res) => {
            let data = '';
            res.on('data', c => { data += c; });
            res.on('end', () => {
                let parsed = data;
                try { parsed = data ? JSON.parse(data) : null; } catch { /* html */ }
                resolve({ status: res.statusCode, headers: res.headers, body: parsed });
            });
        });
        req.on('error', reject);
        if (payload !== undefined) req.write(payload);
        req.end();
    });
}

function readLaunchCode() {
    const launch = JSON.parse(fs.readFileSync(localAdmin.getLaunchFilePath(tempDataDir), 'utf8'));
    const match = /#adc-launch=([A-Za-z0-9_-]{43})$/.exec(launch.url);
    assert.ok(match, 'launch URL carries the code in the fragment');
    return { url: launch.url, code: match[1] };
}

async function signIn() {
    const { code } = readLaunchCode();
    const res = await httpsRequest('POST', '/local-auth/session', { body: { code } });
    assert.equal(res.status, 201);
    return res.body.data.token;
}

test.before(async () => {
    httpServer = http.createServer(app);
    await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
    httpPort = httpServer.address().port;

    if (!hasOpenSsl) {
        return;
    }
    execFileSync(OPENSSL, [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
        '-subj', '/CN=localhost',
        '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
        '-keyout', keyPath, '-out', certPath
    ], { windowsHide: true, stdio: 'ignore' });
    certPem = fs.readFileSync(certPath);

    httpsServer = https.createServer({ cert: certPem, key: fs.readFileSync(keyPath), minVersion: 'TLSv1.2' }, app);
    await new Promise(r => httpsServer.listen(0, '127.0.0.1', r));
    httpsPort = httpsServer.address().port;

    localAdmin.initializeLocalAdmin({ dataDirectory: tempDataDir, origin: `https://localhost:${httpsPort}` });
});

test.beforeEach(() => {
    resetAllRateLimiters();
});

test.after(async () => {
    localAdmin.resetLocalAdmin();
    if (httpsServer) await new Promise(r => httpsServer.close(r));
    if (httpServer) await new Promise(r => httpServer.close(r));
    for (const dir of [tempDataDir, allowedFilesRoot, uiDir, tlsDir]) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* locked WAL on Windows */ }
    }
});

test('Desktop UI hosting and local sign-in are refused over plain HTTP', async () => {
    const ui = await httpRequest('GET', '/ui/');
    assert.equal(ui.status, 403);
    assert.match(ui.body.message, /HTTPS is required/);

    const exchange = await httpRequest('POST', '/local-auth/session', { body: { code: 'x'.repeat(43) } });
    assert.equal(exchange.status, 403);

    // Protected admin routes stay protected over HTTP.
    const devices = await httpRequest('GET', '/admin/devices');
    assert.equal(devices.status, 401);
});

test('initializeLocalAdmin refuses a non-HTTPS origin', () => {
    assert.throws(
        () => localAdmin.initializeLocalAdmin({ dataDirectory: tempDataDir, origin: 'http://localhost:5000' }),
        /HTTPS origin/
    );
});

test('Desktop UI is served over verified HTTPS with CSP and SPA fallback', { skip: !hasOpenSsl && 'Git OpenSSL not found' }, async () => {
    const index = await httpsRequest('GET', '/ui/');
    assert.equal(index.status, 200);
    assert.match(String(index.body), /ADC UI test/);
    assert.match(index.headers['content-security-policy'], /default-src 'self'/);
    assert.match(index.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal(index.headers['cache-control'], 'no-store');
    assert.ok(index.headers['strict-transport-security']);

    const deepLink = await httpsRequest('GET', '/ui/settings');
    assert.equal(deepLink.status, 200);
    assert.match(String(deepLink.body), /ADC UI test/);

    // The public status alias used by the dashboard.
    const status = await httpsRequest('GET', '/status');
    assert.equal(status.status, 200);
    assert.equal(status.body.success, true);
});

test('Launch file: HTTPS URL with code in fragment, single-use code, rotation', { skip: !hasOpenSsl && 'Git OpenSSL not found' }, async () => {
    const first = readLaunchCode();
    assert.match(first.url, new RegExp(`^https://localhost:${httpsPort}/ui/#adc-launch=`));

    const wrong = await httpsRequest('POST', '/local-auth/session', { body: { code: 'A'.repeat(43) } });
    assert.equal(wrong.status, 401);
    const malformed = await httpsRequest('POST', '/local-auth/session', { body: { code: '../etc' } });
    assert.equal(malformed.status, 401);
    const missing = await httpsRequest('POST', '/local-auth/session', { body: {} });
    assert.equal(missing.status, 401);

    const ok = await httpsRequest('POST', '/local-auth/session', { body: { code: first.code } });
    assert.equal(ok.status, 201);
    assert.match(ok.body.data.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(ok.headers['cache-control'], 'no-store');

    const replay = await httpsRequest('POST', '/local-auth/session', { body: { code: first.code } });
    assert.equal(replay.status, 401, 'launch code is single-use');

    const second = readLaunchCode();
    assert.notEqual(second.code, first.code, 'a fresh code is written after use');
});

test('Local sign-in rejects proxy-forwarded requests', { skip: !hasOpenSsl && 'Git OpenSSL not found' }, async () => {
    const { code } = readLaunchCode();
    const res = await httpsRequest('POST', '/local-auth/session', {
        headers: { 'X-Forwarded-For': '203.0.113.7' },
        body: { code }
    });
    assert.equal(res.status, 403);
    // The code was not consumed.
    const ok = await httpsRequest('POST', '/local-auth/session', { body: { code } });
    assert.equal(ok.status, 201);
});

test('Admin session unlocks Desktop UI routes only', { skip: !hasOpenSsl && 'Git OpenSSL not found' }, async () => {
    // Without a token: still 401.
    for (const [method, p] of [['GET', '/admin/devices'], ['GET', '/admin/logs?limit=5'], ['GET', '/admin/settings'], ['POST', '/system/cleanup-temp']]) {
        const res = await httpsRequest(method, p, { body: method === 'POST' ? {} : undefined });
        assert.equal(res.status, 401, `${method} ${p} without token`);
        const forged = await httpsRequest(method, p, { headers: { Authorization: `Bearer ${'Z'.repeat(43)}` }, body: method === 'POST' ? {} : undefined });
        assert.equal(forged.status, 401, `${method} ${p} with forged token`);
    }

    const token = await signIn();
    const auth = { Authorization: `Bearer ${token}` };

    const devices = await httpsRequest('GET', '/admin/devices', { headers: auth });
    assert.equal(devices.status, 200);
    assert.ok(Array.isArray(devices.body.data.devices));

    const logs = await httpsRequest('GET', '/admin/logs?limit=5', { headers: auth });
    assert.equal(logs.status, 200);

    const settings = await httpsRequest('GET', '/admin/settings', { headers: auth });
    assert.equal(settings.status, 200);

    const disconnect = await httpsRequest('POST', '/admin/devices/disconnect', { headers: auth, body: { deviceId: 'no-such-controller' } });
    assert.equal(disconnect.status, 200);

    // Temp cleanup against sandbox directories only.
    const sandboxTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-ui-cleanup-'));
    fs.writeFileSync(path.join(sandboxTemp, 'junk.tmp'), 'x');
    const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, WINDIR: process.env.WINDIR, SystemRoot: process.env.SystemRoot };
    process.env.TEMP = sandboxTemp;
    process.env.TMP = sandboxTemp;
    process.env.WINDIR = sandboxTemp;
    process.env.SystemRoot = sandboxTemp;
    let cleanup;
    try {
        cleanup = await httpsRequest('POST', '/system/cleanup-temp', { headers: auth, body: {} });
    } finally {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
        fs.rmSync(sandboxTemp, { recursive: true, force: true });
    }
    assert.equal(cleanup.status, 200);

    // The admin session is NOT a device token: device-only routes reject it.
    for (const [method, p, body] of [
        ['GET', '/system/info'],
        ['POST', '/system', { command: 'lock' }],
        ['POST', '/application', { action: 'open', application: 'notepad' }],
        ['GET', `/files/list?path=${encodeURIComponent(allowedFilesRoot)}`],
        ['POST', '/input/keyboard/type', { text: 'x' }],
        ['POST', '/confirm/challenge', { operation: 'system.power', args: { command: 'lock' } }]
    ]) {
        const res = await httpsRequest(method, p, { headers: auth, body });
        assert.equal(res.status, 401, `${method} ${p} must reject an admin session`);
    }

    // Sign out ends the session.
    const out = await httpsRequest('DELETE', '/local-auth/session', { headers: auth });
    assert.equal(out.status, 200);
    const after = await httpsRequest('GET', '/admin/devices', { headers: auth });
    assert.equal(after.status, 401);
});

test('HTTPS mode: being on this PC is not enough for /pair, /pair/status or /local/*', { skip: !hasOpenSsl && 'Git OpenSSL not found' }, async () => {
    // No session: rejected even from loopback over HTTPS.
    assert.equal((await httpsRequest('POST', '/pair', { body: {} })).status, 401);
    assert.equal((await httpsRequest('GET', '/pair/status')).status, 401);
    assert.equal((await httpsRequest('POST', '/local/system', { body: { command: 'bogus' } })).status, 401);
    assert.equal((await httpsRequest('POST', '/local/application', { body: { action: 'open', application: 'notepad' } })).status, 401);
    const forged = { Authorization: `Bearer ${'Q'.repeat(43)}` };
    assert.equal((await httpsRequest('POST', '/pair', { headers: forged, body: {} })).status, 401);
    assert.equal((await httpsRequest('POST', '/local/system', { headers: forged, body: { command: 'bogus' } })).status, 401);

    // With a Desktop UI session they work (a bogus system command is refused
    // by validation, proving authentication passed without running anything).
    const auth = { Authorization: `Bearer ${await signIn()}` };
    assert.equal((await httpsRequest('GET', '/pair/status', { headers: auth })).status, 200);
    const sys = await httpsRequest('POST', '/local/system', { headers: auth, body: { command: 'bogus' } });
    assert.equal(sys.status, 400, JSON.stringify(sys.body));
    const qr = await httpsRequest('POST', '/pair', { headers: auth, body: {} });
    assert.equal(qr.status, 200);

    // Plain HTTP (development mode, no TLS) keeps the legacy loopback behaviour.
    assert.equal((await httpRequest('GET', '/pair/status')).status, 200);
});

test('Paired controller tokens keep working on admin routes', { skip: !hasOpenSsl && 'Git OpenSSL not found' }, async () => {
    const uiAuth = { Authorization: `Bearer ${await signIn()}` };
    const qr = await httpsRequest('POST', '/pair', { headers: uiAuth, body: {} });
    assert.equal(qr.status, 200);
    // (pairingData.protocol reflects ADC_TLS_* config, which this harness
    // does not set; the real TLS pairing payload is covered in backend.test.js.)
    const pd = qr.body.data.pairingData;

    const verify = await httpsRequest('POST', '/pair/verify', {
        body: { deviceId: pd.deviceId, pairingToken: pd.pairingToken, pairingPin: qr.body.data.pairingPin, deviceName: 'Test Phone' }
    });
    assert.equal(verify.status, 200);
    const phone = { Authorization: `Bearer ${verify.body.data.authentication.accessToken}` };

    assert.equal((await httpsRequest('GET', '/admin/devices', { headers: phone })).status, 200);
    assert.equal((await httpsRequest('GET', '/system/info', { headers: phone })).status, 200);

    // Desktop UI disconnects that controller; its token stops working.
    const token = await signIn();
    const disc = await httpsRequest('POST', '/admin/devices/disconnect', {
        headers: { Authorization: `Bearer ${token}` },
        body: { deviceId: pd.deviceId }
    });
    assert.equal(disc.status, 200);
    assert.equal((await httpsRequest('GET', '/system/info', { headers: phone })).status, 401);
});

test('Admin session middleware: only loopback + TLS, idle expiry', async () => {
    localAdmin.resetLocalAdmin();
    const code = localAdmin.rotateLaunchCode();
    const session = localAdmin.exchangeLaunchCode(code);
    assert.equal(session.valid, true);

    function run(socket) {
        return new Promise((resolve) => {
            const req = { headers: { authorization: `Bearer ${session.token}` }, socket };
            const res = {
                statusCode: 200,
                status(c) { this.statusCode = c; return this; },
                json(b) { resolve({ status: this.statusCode, body: b, req }); }
            };
            authMiddleware.authenticateLocalAdminOrBearer(req, res, () => resolve({ status: 'next', req }));
        });
    }

    const okLocal = await run({ remoteAddress: '127.0.0.1', encrypted: true });
    assert.equal(okLocal.status, 'next');
    assert.equal(okLocal.req.localAdmin, true);

    const lan = await run({ remoteAddress: '192.168.1.50', encrypted: true });
    assert.equal(lan.status, 401, 'admin session is not accepted from the LAN');

    const plain = await run({ remoteAddress: '127.0.0.1', encrypted: false });
    assert.equal(plain.status, 401, 'admin session is not accepted without TLS');

    const realNow = Date.now;
    try {
        Date.now = () => realNow() + 31 * 60 * 1000; // beyond the 30-minute idle timeout
        const idle = await run({ remoteAddress: '127.0.0.1', encrypted: true });
        assert.equal(idle.status, 401, 'idle session expires');
    } finally {
        Date.now = realNow;
    }

    // Expired launch codes are rejected.
    const late = localAdmin.rotateLaunchCode();
    try {
        Date.now = () => realNow() + 16 * 60 * 1000;
        assert.equal(localAdmin.exchangeLaunchCode(late).valid, false);
    } finally {
        Date.now = realNow;
    }
});
