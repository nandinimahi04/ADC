'use strict';

/*
 * Phase 2 Desktop Agent capabilities: browser navigation and web search,
 * running applications and switching, file search / copy / move, and
 * clipboard read / clear.
 *
 * Every OS side effect (browser launch, PowerShell, clip.exe, window
 * focus) is replaced with a recording stub, so these tests never open a
 * browser, read the real clipboard or change windows.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-p2-db-'));
const allowedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-p2-root-'));
const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adc-p2-outside-'));
process.env.ADC_DATA_DIR = tempDataDir;
process.env.ADC_ALLOWED_DIRS = allowedRoot;

const app = require('../server');
const dbService = require('../src/services/database.service');
const browserService = require('../src/services/browser.service');
const appService = require('../src/services/application.service');
const clipboardService = require('../src/services/clipboard.service');
const { resetAllRateLimiters } = require('../src/middleware/rate-limit.middleware');

let server;
let baseUrl;

function request(method, urlPath, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(urlPath, baseUrl);
        const payload = body !== undefined ? JSON.stringify(body) : undefined;
        const reqHeaders = { ...headers };
        if (payload !== undefined) {
            reqHeaders['Content-Type'] = 'application/json';
            reqHeaders['Content-Length'] = Buffer.byteLength(payload);
        }
        const req = http.request(url, { method, headers: reqHeaders }, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => {
                let parsed = null;
                try { parsed = data ? JSON.parse(data) : null; } catch { parsed = data; }
                resolve({ status: res.statusCode, headers: res.headers, body: parsed });
            });
        });
        req.on('error', reject);
        if (payload !== undefined) req.write(payload);
        req.end();
    });
}

async function pair() {
    const pairRes = await request('POST', '/pair', { body: {} });
    assert.equal(pairRes.status, 200);
    const { pairingData } = pairRes.body.data;
    const verifyRes = await request('POST', '/pair/verify', {
        body: { deviceId: pairingData.deviceId, pairingToken: pairingData.pairingToken, deviceName: 'Phase 2 Phone' }
    });
    assert.equal(verifyRes.status, 200);
    const accessToken = verifyRes.body.data.authentication.accessToken;
    return { Authorization: `Bearer ${accessToken}` };
}

async function confirmToken(auth, operation, args = {}) {
    const res = await request('POST', '/confirm/challenge', { headers: auth, body: { operation, args } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.data.confirmToken;
}

function historyText() {
    return JSON.stringify(dbService.getCommandHistory(1000));
}

// Recording stubs ------------------------------------------------------------

const launches = [];
const powershellCalls = [];
let powershellReply = '';
let clipboardText = '';
let clipboardCleared = 0;

const original = {
    browser: { ...browserService._deps },
    windows: { ...appService._windowDeps },
    clipboard: { ...clipboardService._deps }
};

test.before(async () => {
    browserService._deps.resolveExecutable = async (browser) => `C:\\Fake\\${browser}.exe`;
    browserService._deps.shouldMinimize = () => true;
    browserService._deps.minimizeAllWindows = async () => true;
    browserService._deps.launch = async (executable, url) => { launches.push({ executable, url }); return 1234; };

    appService._windowDeps.runPowerShell = async (script, env) => {
        powershellCalls.push({ script, env });
        return powershellReply;
    };

    clipboardService._deps.readRaw = async () => Buffer.from(clipboardText, 'utf8').toString('base64');
    clipboardService._deps.clear = async () => { clipboardCleared++; };

    await new Promise((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
            baseUrl = `http://127.0.0.1:${server.address().port}`;
            resolve();
        });
    });
});

test.beforeEach(() => resetAllRateLimiters());

test.after(async () => {
    Object.assign(browserService._deps, original.browser);
    Object.assign(appService._windowDeps, original.windows);
    Object.assign(clipboardService._deps, original.clipboard);
    if (server) await new Promise((resolve) => server.close(resolve));
    for (const dir of [tempDataDir, allowedRoot, outsideDir]) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* locked WAL files */ }
    }
});

// ---------------------------------------------------------------------------

test('All Phase 2 routes require authentication', async () => {
    const routes = [
        ['POST', '/browser/open'], ['POST', '/browser/search'],
        ['GET', '/application/running'], ['POST', '/application/switch'],
        ['GET', '/files/search'], ['POST', '/files/copy'], ['POST', '/files/move'],
        ['POST', '/clipboard/read'], ['POST', '/clipboard/clear']
    ];
    for (const [method, route] of routes) {
        const res = await request(method, route, method === 'GET' ? {} : { body: {} });
        assert.equal(res.status, 401, `${method} ${route}`);
    }
});

test('Browser URL validation', () => {
    const ok = (input, expected) => assert.equal(browserService.validateWebUrl(input).href, expected, input);
    ok('example.com', 'https://example.com/');
    ok('www.youtube.com/watch?v=abc', 'https://www.youtube.com/watch?v=abc');
    ok('http://example.com/a b'.replace(' ', '%20'), 'http://example.com/a%20b');
    ok('example.com:8080/path', 'https://example.com:8080/path');
    ok('https://192.168.1.10/status', 'https://192.168.1.10/status');

    const bad = [
        '', '   ', 'javascript:alert(1)', 'file:///C:/Windows/win.ini', 'ftp://example.com',
        'data:text/html,hi', 'https://user:pass@example.com', 'http://localhost:5000/ui',
        'localhost', 'https://127.0.0.1', 'http://127.8.0.1', 'https://[::1]/', 'http://0.0.0.0',
        'http://169.254.169.254/latest/meta-data', 'https://[fe80::1]/', 'http://app.localhost',
        'not a url', 'intranet', `https://example.com/${'a'.repeat(2100)}`, 'https://exa\nmple.com'
    ];
    for (const input of bad) {
        assert.throws(() => browserService.validateWebUrl(input), (e) => e.statusCode === 400, JSON.stringify(input));
    }
});

test('Browser open and search launch only a validated https address, without logging queries', async () => {
    const auth = await pair();
    launches.length = 0;

    const opened = await request('POST', '/browser/open', { headers: auth, body: { url: 'github.com/openai', browser: 'edge' } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.deepEqual(launches, [{ executable: 'C:\\Fake\\edge.exe', url: 'https://github.com/openai' }]);
    assert.equal(opened.body.data.browser, 'edge');
    assert.equal(opened.body.data.minimizedOthers, true);

    // Refused addresses never reach the browser.
    for (const url of ['javascript:alert(1)', 'http://localhost:5000/ui', 'file:///C:/x', 'https://a:b@example.com']) {
        const res = await request('POST', '/browser/open', { headers: auth, body: { url } });
        assert.equal(res.status, 400, url);
    }
    assert.equal(launches.length, 1);

    const badBrowser = await request('POST', '/browser/open', { headers: auth, body: { url: 'example.com', browser: 'cmd.exe' } });
    assert.equal(badBrowser.status, 400);
    assert.equal(launches.length, 1);

    const secretQuery = 'my private medical question & more';
    const searched = await request('POST', '/browser/search', { headers: auth, body: { query: secretQuery } });
    assert.equal(searched.status, 200, JSON.stringify(searched.body));
    assert.equal(launches.length, 2);
    assert.equal(launches[1].executable, 'C:\\Fake\\chrome.exe');
    assert.equal(launches[1].url, `https://www.google.com/search?q=${encodeURIComponent(secretQuery)}`);

    const bing = await request('POST', '/browser/search', { headers: auth, body: { query: 'weather', engine: 'bing' } });
    assert.equal(bing.status, 200);
    assert.match(launches[2].url, /^https:\/\/www\.bing\.com\/search\?q=weather$/);

    assert.equal((await request('POST', '/browser/search', { headers: auth, body: { query: 'x', engine: 'evil.com' } })).status, 400);
    assert.equal((await request('POST', '/browser/search', { headers: auth, body: { query: '' } })).status, 400);
    assert.equal((await request('POST', '/browser/search', { headers: auth, body: { query: 'a'.repeat(301) } })).status, 400);
    assert.equal(launches.length, 3);

    const history = historyText();
    assert.ok(!history.includes('medical'), 'search text must not be logged');
    assert.ok(!history.includes('/openai'), 'full addresses must not be logged');
    assert.ok(history.includes('open:github.com'));
});

test('Running applications are listed with clean titles; switching passes names only as data', async () => {
    const auth = await pair();
    powershellCalls.length = 0;
    powershellReply = JSON.stringify([
        { Id: 10, ProcessName: 'chrome', MainWindowTitle: 'Inbox - Chrome' },
        { Id: 11, ProcessName: 'chrome', MainWindowTitle: 'Docs - Chrome' },
        { Id: 12, ProcessName: 'Code', MainWindowTitle: 'server.js\u0007 - Visual Studio Code' },
        { Id: 13, ProcessName: 'Spotify', MainWindowTitle: 'x'.repeat(500) },
        { Id: 14, ProcessName: 'bad name; rm', MainWindowTitle: 'ignored' }
    ]);

    const listed = await request('GET', '/application/running', { headers: auth });
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const apps = listed.body.data.applications;
    assert.deepEqual(apps.map(a => a.name), ['Google Chrome', 'Spotify', 'Visual Studio Code']);
    assert.equal(apps[0].windows, 2);
    assert.equal(apps[0].application, 'chrome');
    assert.equal(apps[2].title, 'server.js - Visual Studio Code');
    assert.ok(apps[1].title.length <= 120);
    assert.deepEqual(powershellCalls[0].env, {});

    powershellCalls.length = 0;
    powershellReply = 'OK|42|Code';
    const switched = await request('POST', '/application/switch', { headers: auth, body: { application: 'visual studio code' } });
    assert.equal(switched.status, 200, JSON.stringify(switched.body));
    assert.equal(switched.body.data.pid, 42);
    assert.deepEqual(powershellCalls[0].env, { ADC_PROCESS_NAMES: 'code' });
    assert.ok(!powershellCalls[0].script.includes('visual studio'), 'request values never enter the script text');

    powershellReply = 'OK|7|Spotify';
    const byProcess = await request('POST', '/application/switch', { headers: auth, body: { application: 'Spotify' } });
    assert.equal(byProcess.status, 200);
    assert.deepEqual(powershellCalls[1].env, { ADC_PROCESS_NAMES: 'Spotify' });

    powershellReply = 'NOT_FOUND';
    const missing = await request('POST', '/application/switch', { headers: auth, body: { application: 'firefox' } });
    assert.equal(missing.status, 404);

    const callsBefore = powershellCalls.length;
    for (const application of ['notepad; Stop-Computer', '$(calc)', 'a,b', '*', '../x', '']) {
        const res = await request('POST', '/application/switch', { headers: auth, body: { application } });
        assert.equal(res.status, 400, application);
    }
    assert.equal(powershellCalls.length, callsBefore, 'invalid names never reach PowerShell');
});

test('File search stays inside allowed folders and skips sensitive files', async () => {
    const auth = await pair();
    const work = fs.mkdtempSync(path.join(allowedRoot, 'search-'));
    fs.mkdirSync(path.join(work, 'Reports', '2024'), { recursive: true });
    fs.writeFileSync(path.join(work, 'Reports', '2024', 'Budget-report.xlsx'), 'x');
    fs.writeFileSync(path.join(work, 'report-notes.txt'), 'x');
    fs.writeFileSync(path.join(work, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(work, 'server.key'), 'k');
    fs.writeFileSync(path.join(outsideDir, 'report-outside.txt'), 'x');

    const res = await request('GET', `/files/search?path=${encodeURIComponent(work)}&query=report`, { headers: auth });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const names = res.body.data.items.map(i => i.name).sort();
    assert.deepEqual(names, ['Budget-report.xlsx', 'Reports', 'report-notes.txt']);

    const all = await request('GET', '/files/search?query=report', { headers: auth });
    assert.equal(all.status, 200);
    assert.ok(all.body.data.items.every(i => i.path.toLowerCase().startsWith(fs.realpathSync(allowedRoot).toLowerCase())
        || i.path.toLowerCase().startsWith(allowedRoot.toLowerCase())));
    assert.ok(!all.body.data.items.some(i => i.name === 'report-outside.txt'));

    const secrets = await request('GET', `/files/search?path=${encodeURIComponent(work)}&query=.env`, { headers: auth });
    assert.equal(secrets.status, 200);
    assert.equal(secrets.body.data.items.length, 0);
    const keys = await request('GET', `/files/search?path=${encodeURIComponent(work)}&query=server`, { headers: auth });
    assert.equal(keys.body.data.items.length, 0);

    assert.equal((await request('GET', `/files/search?path=${encodeURIComponent(outsideDir)}&query=report`, { headers: auth })).status, 403);
    assert.equal((await request('GET', `/files/search?path=${encodeURIComponent(path.join(work, '..', '..'))}&query=report`, { headers: auth })).status, 403);
    for (const query of ['', '*', 'a/b', '..\\x', 'x'.repeat(101)]) {
        const bad = await request('GET', `/files/search?path=${encodeURIComponent(work)}&query=${encodeURIComponent(query)}`, { headers: auth });
        assert.equal(bad.status, 400, JSON.stringify(query));
    }
});

test('File copy never overwrites and stays inside allowed folders', async () => {
    const auth = await pair();
    const work = fs.mkdtempSync(path.join(allowedRoot, 'copy-'));
    const src = path.join(work, 'a.txt');
    const dest = path.join(work, 'dest');
    fs.writeFileSync(src, 'hello');
    fs.mkdirSync(dest);

    const copied = await request('POST', '/files/copy', { headers: auth, body: { path: src, destination: dest } });
    assert.equal(copied.status, 201, JSON.stringify(copied.body));
    assert.equal(fs.readFileSync(path.join(dest, 'a.txt'), 'utf8'), 'hello');
    assert.equal(fs.existsSync(src), true);

    fs.writeFileSync(src, 'changed');
    const again = await request('POST', '/files/copy', { headers: auth, body: { path: src, destination: dest } });
    assert.equal(again.status, 409);
    assert.equal(fs.readFileSync(path.join(dest, 'a.txt'), 'utf8'), 'hello', 'existing file is not overwritten');

    assert.equal((await request('POST', '/files/copy', { headers: auth, body: { path: src, destination: outsideDir } })).status, 403);
    assert.equal(fs.existsSync(path.join(outsideDir, 'a.txt')), false);
    assert.equal((await request('POST', '/files/copy', { headers: auth, body: { path: dest, destination: work } })).status, 400);
    assert.equal((await request('POST', '/files/copy', { headers: auth, body: { path: src, destination: src } })).status, 400);
    assert.equal((await request('POST', '/files/copy', { headers: auth, body: { path: src, destination: work } })).status, 409);

    fs.writeFileSync(path.join(work, '.env'), 'SECRET=1');
    assert.equal((await request('POST', '/files/copy', { headers: auth, body: { path: path.join(work, '.env'), destination: dest } })).status, 403);
    assert.equal(fs.existsSync(path.join(dest, '.env')), false);
});

test('File move needs a confirmation bound to both the item and the destination', async () => {
    const auth = await pair();
    const work = fs.mkdtempSync(path.join(allowedRoot, 'move-'));
    const src = path.join(work, 'm.txt');
    const destA = path.join(work, 'A');
    const destB = path.join(work, 'B');
    fs.writeFileSync(src, 'move me');
    fs.mkdirSync(destA);
    fs.mkdirSync(destB);

    const unconfirmed = await request('POST', '/files/move', { headers: auth, body: { path: src, destination: destA } });
    assert.equal(unconfirmed.status, 403);
    assert.equal(fs.existsSync(src), true);

    // A token for destination A cannot move the file to B.
    const tokenA = await confirmToken(auth, 'files.move', { path: src, destination: destA });
    const wrong = await request('POST', '/files/move', {
        headers: { ...auth, 'X-ADC-Confirm-Token': tokenA },
        body: { path: src, destination: destB }
    });
    assert.equal(wrong.status, 403);
    assert.equal(fs.existsSync(src), true);

    const tokenA2 = await confirmToken(auth, 'files.move', { path: src, destination: destA });
    const moved = await request('POST', '/files/move', {
        headers: { ...auth, 'X-ADC-Confirm-Token': tokenA2 },
        body: { path: src, destination: destA }
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(fs.existsSync(src), false);
    assert.equal(fs.readFileSync(path.join(destA, 'm.txt'), 'utf8'), 'move me');

    // The token is single use.
    const replay = await request('POST', '/files/move', {
        headers: { ...auth, 'X-ADC-Confirm-Token': tokenA2 },
        body: { path: path.join(destA, 'm.txt'), destination: work }
    });
    assert.equal(replay.status, 403);

    // Never overwrites; refuses moving a folder into itself, the allowed root, or outside.
    fs.writeFileSync(path.join(destB, 'm.txt'), 'other');
    const clash = await request('POST', '/files/move', { headers: auth, body: { path: path.join(destA, 'm.txt'), destination: destB } });
    assert.equal(clash.status, 409);
    assert.equal(fs.readFileSync(path.join(destB, 'm.txt'), 'utf8'), 'other');

    fs.mkdirSync(path.join(destA, 'inner'));
    assert.equal((await request('POST', '/files/move', { headers: auth, body: { path: destA, destination: path.join(destA, 'inner') } })).status, 400);
    assert.equal((await request('POST', '/files/move', { headers: auth, body: { path: allowedRoot, destination: destB } })).status, 403);
    assert.equal((await request('POST', '/files/move', { headers: auth, body: { path: path.join(destA, 'm.txt'), destination: outsideDir } })).status, 403);
    assert.equal(fs.existsSync(path.join(destA, 'm.txt')), true);
});

test('Clipboard read and clear need confirmation; text is capped and never logged', async () => {
    const auth = await pair();
    clipboardText = 'TOP-SECRET-CLIPBOARD ' + 'z'.repeat(3000);
    clipboardCleared = 0;

    const unconfirmed = await request('POST', '/clipboard/read', { headers: auth, body: {} });
    assert.equal(unconfirmed.status, 403);

    const wrongOp = await confirmToken(auth, 'clipboard.clear');
    const wrong = await request('POST', '/clipboard/read', { headers: { ...auth, 'X-ADC-Confirm-Token': wrongOp }, body: {} });
    assert.equal(wrong.status, 403);

    const token = await confirmToken(auth, 'clipboard.read');
    const read = await request('POST', '/clipboard/read', { headers: { ...auth, 'X-ADC-Confirm-Token': token }, body: {} });
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.equal(read.headers['cache-control'], 'no-store');
    assert.equal(read.body.data.text.length, clipboardService.MAX_TEXT_LENGTH);
    assert.equal(read.body.data.truncated, true);
    assert.equal(read.body.data.length, clipboardText.length);
    assert.ok(read.body.data.text.startsWith('TOP-SECRET-CLIPBOARD'));

    clipboardText = 'line 1\r\nline 2 – ünïcode';
    const token2 = await confirmToken(auth, 'clipboard.read');
    const read2 = await request('POST', '/clipboard/read', { headers: { ...auth, 'X-ADC-Confirm-Token': token2 }, body: {} });
    assert.equal(read2.body.data.text, clipboardText);
    assert.equal(read2.body.data.truncated, false);

    assert.equal((await request('POST', '/clipboard/clear', { headers: auth, body: {} })).status, 403);
    assert.equal(clipboardCleared, 0);
    const clearToken = await confirmToken(auth, 'clipboard.clear');
    const cleared = await request('POST', '/clipboard/clear', { headers: { ...auth, 'X-ADC-Confirm-Token': clearToken }, body: {} });
    assert.equal(cleared.status, 200);
    assert.equal(clipboardCleared, 1);

    const history = historyText();
    assert.ok(!history.includes('TOP-SECRET'), 'clipboard text must never be logged');
    assert.ok(!history.includes('ünïcode'), 'clipboard text must never be logged');
});
