const os = require('os');
const net = require('net');

function normalizeIp(rawIp) {
    if (typeof rawIp !== 'string') {
        return '';
    }

    let ip = rawIp.trim();

    // Strip IPv6 zone index (e.g., fe80::1%eth0)
    const zoneIndex = ip.indexOf('%');
    if (zoneIndex !== -1) {
        ip = ip.slice(0, zoneIndex);
    }

    // Normalize IPv4-mapped IPv6 (e.g., ::ffff:192.168.1.10)
    if (ip.toLowerCase().startsWith('::ffff:')) {
        const mapped = ip.slice(7);
        if (net.isIPv4(mapped)) {
            return mapped;
        }
    }

    return ip;
}

function isLoopbackIp(rawIp) {
    const ip = normalizeIp(rawIp);
    if (!ip) {
        return false;
    }

    if (ip === '::1') {
        return true;
    }

    if (net.isIPv4(ip)) {
        const octets = ip.split('.').map(Number);
        return octets[0] === 127;
    }

    return false;
}

function isPrivateLanIp(rawIp) {
    const ip = normalizeIp(rawIp);
    if (!ip) {
        return false;
    }

    if (isLoopbackIp(ip)) {
        return true;
    }

    if (net.isIPv4(ip)) {
        const [a, b] = ip.split('.').map(Number);

        // 10.0.0.0/8
        if (a === 10) return true;

        // 172.16.0.0/12
        if (a === 172 && b >= 16 && b <= 31) return true;

        // 192.168.0.0/16
        if (a === 192 && b === 168) return true;

        // 169.254.0.0/16 (link-local)
        if (a === 169 && b === 254) return true;

        return false;
    }

    if (net.isIPv6(ip)) {
        const lower = ip.toLowerCase();
        // fc00::/7 (Unique local address) or fe80::/10 (Link-local)
        if (/^(fc|fd)[0-9a-f]{2}:/.test(lower)) return true;
        if (/^fe[89ab][0-9a-f]:/.test(lower)) return true;
        return false;
    }

    return false;
}

/**
 * Returns the first usable private LAN IPv4 address.
 * Falls back to any non-internal IPv4 address, then 127.0.0.1.
 */
function getLocalIPAddress() {
    const interfaces = os.networkInterfaces();
    const candidates = [];

    for (const interfaceName of Object.keys(interfaces)) {
        const addresses = interfaces[interfaceName];
        if (!addresses) continue;

        for (const address of addresses) {
            if (address.family !== 'IPv4' || address.internal) {
                continue;
            }
            candidates.push(address.address);
        }
    }

    const privateCandidate = candidates.find(ip => isPrivateLanIp(ip) && !ip.startsWith('169.254.'));
    if (privateCandidate) {
        return privateCandidate;
    }

    if (candidates.length > 0) {
        return candidates[0];
    }

    return '127.0.0.1';
}

module.exports = {
    normalizeIp,
    isLoopbackIp,
    isPrivateLanIp,
    getLocalIPAddress
};
