#!/usr/bin/env node
'use strict';

/*
 * Opens the Desktop UI in the default browser with the agent's current
 * single-use sign-in link.
 *
 * The link is read from <dataDir>/desktop-ui-launch.json, which the running
 * agent writes with an owner-only ACL. Only the signed-in Windows user (or an
 * administrator) can read it. The agent must be running with HTTPS.
 *
 * Usage:  npm run open-ui            open the browser
 *         npm run open-ui -- --print print the link instead (do not share it)
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const dataDirectory = process.env.ADC_DATA_DIR
    ? path.resolve(process.env.ADC_DATA_DIR)
    : path.join(__dirname, '..', 'data');

const launchFile = path.join(dataDirectory, 'desktop-ui-launch.json');

function fail(message) {
    console.error(`[open-ui] ${message}`);
    process.exit(1);
}

if (!fs.existsSync(launchFile)) {
    fail(
        'No sign-in link found. Start the agent with HTTPS configured ' +
        '(see README: TLS certificate), then run this again.'
    );
}

let launch;
try {
    launch = JSON.parse(fs.readFileSync(launchFile, 'utf8'));
} catch {
    fail('The sign-in link file is unreadable. Restart the agent.');
}

const url = typeof launch?.url === 'string' ? launch.url : '';
if (!/^https:\/\/localhost:\d+\/ui\/#adc-launch=[A-Za-z0-9_-]{43}$/.test(url)) {
    fail('The sign-in link is malformed. Restart the agent.');
}

if (launch.expiresAt && Date.parse(launch.expiresAt) <= Date.now()) {
    fail('The sign-in link has expired and the agent is not refreshing it. Is the agent running?');
}

if (process.argv.includes('--print')) {
    console.log(url);
    process.exit(0);
}

if (process.platform !== 'win32') {
    console.log(url);
    process.exit(0);
}

// FileProtocolHandler opens the URL in the default browser without going
// through a shell, so the URL is never re-parsed by cmd.exe.
execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }, (error) => {
    if (error) {
        fail(`Could not open the browser: ${error.message}`);
    }
    console.log('[open-ui] Desktop UI opened in your default browser. The link works once.');
});
