'use strict';

/*
 * Opens a website or a web search in a browser on this laptop.
 *
 * Safety:
 * - Only http:// and https:// addresses. No user name or password in the
 *   address, nothing on this laptop itself (localhost, 127.x, ::1) and no
 *   link-local addresses (169.254.x, fe80::).
 * - The validated address is passed to the browser executable as one
 *   argument with shell:false: nothing is run through a shell.
 * - Searches use a fixed search-engine address with the query encoded.
 * - Only the host name is logged, never the full address or the search text.
 */

const net = require('net');
const { spawn } = require('child_process');

const { HttpError } = require('../utils/http.util');
const { addCommandHistory } = require('./database.service');
const applicationService = require('./application.service');

const MAX_URL_LENGTH = 2048;
const MAX_QUERY_LENGTH = 300;
const BROWSERS = ['chrome', 'edge', 'firefox'];

const SEARCH_ENGINES = {
    google: 'https://www.google.com/search?q=',
    bing: 'https://www.bing.com/search?q=',
    duckduckgo: 'https://duckduckgo.com/?q='
};

function launchBrowserProcess(executable, url) {
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn(executable, [url], {
                detached: true,
                shell: false,
                windowsHide: false,
                stdio: 'ignore'
            });
        } catch (error) {
            reject(error);
            return;
        }
        child.once('error', reject);
        child.once('spawn', () => {
            child.unref();
            resolve(child.pid || null);
        });
    });
}

// Replaceable in tests so they never open a real browser or touch real windows.
const deps = {
    resolveExecutable: (browser) => applicationService.resolveExecutable(browser),
    minimizeAllWindows: () => applicationService.minimizeAllWindows(),
    shouldMinimize: () => applicationService.shouldMinimizeBeforeOpen(),
    launch: launchBrowserProcess
};

function isBlockedHost(hostname) {
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!host) return true;
    if (host === 'localhost' || host.endsWith('.localhost')) return true;

    const ipVersion = net.isIP(host);
    if (ipVersion === 4) {
        const [a, b] = host.split('.').map(Number);
        return a === 127 || a === 0 || (a === 169 && b === 254);
    }
    if (ipVersion === 6) {
        if (host === '::1' || host === '::') return true;
        if (/^fe[89ab][0-9a-f]:/.test(host)) return true;
        const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
        return mapped ? isBlockedHost(mapped[1]) : false;
    }
    return false;
}

/** Returns the normalized address, or throws a 400 HttpError explaining why it was refused. */
function validateWebUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        throw new HttpError(400, 'A website address is required.');
    }
    let value = rawUrl.trim();
    if (value.length > MAX_URL_LENGTH) {
        throw new HttpError(400, 'The website address is too long.');
    }
    if (/[\s\x00-\x1f\x7f]/.test(value)) {
        throw new HttpError(400, 'The website address cannot contain spaces or control characters.');
    }

    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(value);
    if (!hasScheme || /^[^:/]+:\d+(\/|$)/.test(value)) {
        // "example.com" or "example.com:8080/path" -> https://
        value = `https://${value}`;
    }

    let url;
    try {
        url = new URL(value);
    } catch {
        throw new HttpError(400, 'That is not a valid website address.');
    }

    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new HttpError(400, 'Only http:// and https:// website addresses can be opened.');
    }
    if (url.username || url.password) {
        throw new HttpError(400, 'Website addresses with a user name or password are not allowed.');
    }
    if (isBlockedHost(url.hostname)) {
        throw new HttpError(400, 'Addresses on this laptop itself or link-local addresses cannot be opened.');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!net.isIP(host) && !host.includes('.')) {
        throw new HttpError(400, `"${host}" is not a website address. Try something like example.com.`);
    }
    if (url.href.length > MAX_URL_LENGTH) {
        throw new HttpError(400, 'The website address is too long.');
    }
    return url;
}

function normalizeBrowser(browser) {
    if (browser === undefined || browser === null || browser === '') {
        return null;
    }
    if (typeof browser !== 'string') {
        throw new HttpError(400, 'browser must be a string.');
    }
    const name = applicationService.normalizeApplicationName(browser);
    if (!BROWSERS.includes(name)) {
        throw new HttpError(400, `Unsupported browser: ${browser}. Use chrome, edge or firefox.`);
    }
    return name;
}

async function findBrowser(preferred) {
    if (preferred) {
        return { browser: preferred, executable: await deps.resolveExecutable(preferred) };
    }
    for (const browser of BROWSERS) {
        try {
            return { browser, executable: await deps.resolveExecutable(browser) };
        } catch {
            // try the next browser
        }
    }
    throw new HttpError(404, 'No supported browser (Chrome, Edge or Firefox) was found on this laptop.');
}

function record(command, status, message) {
    try {
        addCommandHistory('browser', command, status, message);
    } catch {
        // history is best effort
    }
}

async function launchUrl(url, preferredBrowser, logLabel) {
    const { browser, executable } = await findBrowser(preferredBrowser);

    let minimizedOthers = false;
    if (deps.shouldMinimize()) {
        minimizedOthers = await deps.minimizeAllWindows();
    }

    try {
        await deps.launch(executable, url.href);
    } catch (error) {
        record(logLabel, 'failed', 'Browser could not be started.');
        throw new HttpError(500, `Unable to start ${applicationService.DISPLAY_NAMES[browser]}.`);
    }
    record(logLabel, 'success', applicationService.DISPLAY_NAMES[browser]);
    return { browser, minimizedOthers };
}

async function openWebsite(rawUrl, rawBrowser) {
    const url = validateWebUrl(rawUrl);
    const preferred = normalizeBrowser(rawBrowser);
    const { browser, minimizedOthers } = await launchUrl(url, preferred, `open:${url.hostname}`);
    return {
        url: url.href,
        host: url.hostname,
        browser,
        minimizedOthers,
        message: `Opened ${url.hostname} in ${applicationService.DISPLAY_NAMES[browser]}.`
    };
}

async function webSearch(rawQuery, rawBrowser, rawEngine) {
    if (typeof rawQuery !== 'string' || !rawQuery.trim()) {
        throw new HttpError(400, 'Search text is required.');
    }
    const query = rawQuery.trim().replace(/\s+/g, ' ');
    if (query.length > MAX_QUERY_LENGTH) {
        throw new HttpError(400, `Search text is too long (${MAX_QUERY_LENGTH} characters maximum).`);
    }
    if (/[\x00-\x1f\x7f]/.test(query)) {
        throw new HttpError(400, 'Search text cannot contain control characters.');
    }
    const engine = rawEngine === undefined || rawEngine === null || rawEngine === ''
        ? 'google'
        : String(rawEngine).trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(SEARCH_ENGINES, engine)) {
        throw new HttpError(400, 'Unsupported search engine. Use google, bing or duckduckgo.');
    }
    const preferred = normalizeBrowser(rawBrowser);
    const url = new URL(SEARCH_ENGINES[engine] + encodeURIComponent(query));
    // The search text is never logged.
    const { browser, minimizedOthers } = await launchUrl(url, preferred, `search:${engine}`);
    return {
        engine,
        browser,
        minimizedOthers,
        message: `Searching ${engine} in ${applicationService.DISPLAY_NAMES[browser]}.`
    };
}

module.exports = {
    SEARCH_ENGINES,
    validateWebUrl,
    openWebsite,
    webSearch,
    _deps: deps
};
