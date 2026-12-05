'use strict';

/*
 * Hardware profile -> AI tier.
 *
 *   basic : < 8 GB RAM and no GPU with >= 4 GB  -> rule-based parser only
 *   mid   : >= 8 GB RAM, or an NVIDIA GPU with >= 4 GB VRAM -> ~3B model
 *   high  : >= 16 GB RAM and >= 8 GB VRAM -> 7-8B model
 *
 * GPU detection uses nvidia-smi if present (no shell, short timeout).
 * Results are cached for the life of the process.
 */

const os = require('os');
const { execFile } = require('child_process');

let cached = null;

function queryNvidiaGpus() {
    return new Promise((resolve) => {
        execFile(
            'nvidia-smi',
            ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
            { windowsHide: true, timeout: 5000 },
            (error, stdout) => {
                if (error || typeof stdout !== 'string') {
                    return resolve([]);
                }
                const gpus = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
                    const [name, memMiB] = line.split(',').map(s => s.trim());
                    const vramGB = Math.round((Number(memMiB) / 1024) * 10) / 10;
                    return { vendor: 'NVIDIA', name: String(name).slice(0, 100), vramGB: Number.isFinite(vramGB) ? vramGB : null };
                });
                resolve(gpus);
            }
        );
    });
}

function classifyTier({ ramGB, vramGB }) {
    const gpu = vramGB || 0;
    if (ramGB >= 16 && gpu >= 8) return 'high';
    if (ramGB >= 8 || gpu >= 4) return 'mid';
    return 'basic';
}

async function getHardwareProfile({ refresh = false, gpuQuery = queryNvidiaGpus } = {}) {
    if (cached && !refresh) {
        return cached;
    }
    const ramGB = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
    const cpus = os.cpus();
    const gpus = await gpuQuery();
    const vramGB = gpus.reduce((max, g) => Math.max(max, g.vramGB || 0), 0);

    cached = {
        ramGB,
        cpuModel: cpus[0]?.model?.trim() || 'unknown',
        cpuThreads: cpus.length,
        gpus,
        vramGB,
        tier: classifyTier({ ramGB, vramGB })
    };
    return cached;
}

function resetHardwareCache() {
    cached = null;
}

module.exports = {
    classifyTier,
    getHardwareProfile,
    resetHardwareCache
};
