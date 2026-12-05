'use strict';

/*
 * Static and (when Docker is installed) live validation of the optional
 * Ollama Docker Compose setup in <repo>/docker.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const dockerDir = path.resolve(__dirname, '..', '..', '..', 'docker');
const composePath = path.join(dockerDir, 'compose.yaml');
const gpuPath = path.join(dockerDir, 'compose.gpu.yaml');

function stripComments(text) {
    return text
        .split(/\r?\n/)
        .map(line => line.replace(/(^|\s)#.*$/, ''))
        .filter(line => line.trim() !== '')
        .join('\n');
}

function findDocker() {
    const candidates = ['docker', 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe'];
    for (const candidate of candidates) {
        try {
            execFileSync(candidate, ['compose', 'version'], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
            return candidate;
        } catch { /* not available */ }
    }
    return null;
}

const docker = findDocker();
const yaml = stripComments(fs.readFileSync(composePath, 'utf8'));

test('Compose: Ollama image is pinned (never latest)', () => {
    const image = /image:\s*(\S+)/.exec(yaml)?.[1];
    assert.ok(image, 'image is set');
    assert.match(image, /^ollama\/ollama:\$\{ADC_OLLAMA_VERSION:-\d+\.\d+\.\d+\}$/);
    assert.doesNotMatch(yaml, /:latest\b/);
});

test('Compose: every published port is bound to 127.0.0.1 only', () => {
    const portBlock = /ports:\n((?:\s+-\s.*\n?)+)/.exec(yaml);
    assert.ok(portBlock, 'ports block exists');
    const entries = portBlock[1].split('\n').map(l => l.trim()).filter(Boolean);
    assert.ok(entries.length >= 1);
    for (const entry of entries) {
        assert.match(entry, /^-\s*"127\.0\.0\.1:/, `port entry must be loopback-only: ${entry}`);
    }
    assert.doesNotMatch(yaml, /network_mode:\s*host/);
    assert.doesNotMatch(yaml, /0\.0\.0\.0:\$\{|"0\.0\.0\.0:\d+:/, 'no 0.0.0.0 host binding');
});

test('Compose: persistent named volume for models', () => {
    assert.match(yaml, /-\s*adc-ollama-models:\/root\/\.ollama/);
    assert.match(yaml, /^volumes:\n\s+adc-ollama-models:/m);
});

test('Compose: hardened container options, no privileged mode, no agent service', () => {
    assert.match(yaml, /no-new-privileges:true/);
    assert.match(yaml, /cap_drop:\n\s+-\s*ALL/);
    assert.doesNotMatch(yaml, /privileged:\s*true/);
    assert.doesNotMatch(yaml, /docker\.sock/);
    // The Desktop Agent must stay native on Windows.
    const services = /services:\n((?:\s{2}\S.*\n(?:\s{4,}.*\n)*)+)/.exec(yaml + '\n')[1]
        .split('\n').filter(l => /^\s{2}[a-z0-9_-]+:\s*$/i.test(l)).map(l => l.trim().replace(':', ''));
    assert.deepEqual(services, ['ollama']);
});

test('Compose: GPU override only adds an NVIDIA device reservation', () => {
    const gpu = stripComments(fs.readFileSync(gpuPath, 'utf8'));
    assert.match(gpu, /driver:\s*nvidia/);
    assert.doesNotMatch(gpu, /ports:|privileged|network_mode/);
});

test('Compose: docker compose config validates (requires Docker)', { skip: !docker && 'Docker is not installed on this machine' }, () => {
    const out = execFileSync(docker, ['compose', '-f', composePath, 'config', '--format', 'json'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const config = JSON.parse(out);
    const ports = config.services.ollama.ports;
    assert.ok(ports.every(p => p.host_ip === '127.0.0.1'));
    assert.equal(config.services.ollama.image, 'ollama/ollama:0.34.0');
});
