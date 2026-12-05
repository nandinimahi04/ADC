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
// Virtual adapters (WSL/Docker/Hyper-V, VPNs, VMs) are not reachable from a phone on the Wi-Fi.
const VIRTUAL_ADAPTER = /(vethernet|wsl|hyper-v|docker|virtualbox|vmware|vbox|loopback|bluetooth|tailscale|zerotier|hamachi|tap-|tun|wireguard|npcap)/i;
const PHYSICAL_ADAPTER = /(wi-?fi|wlan|wireless|ethernet|^en|^eth)/i;

/**
 * Picks the address of this laptop that phones on the same LAN can reach.
 * ADC_ADVERTISE_IP overrides the choice (for unusual network setups).
 */
function getLocalIPAddress(interfaces = os.networkInterfaces(), override = process.env.ADC_ADVERTISE_IP) {
    const forced = normalizeIp(override || '');
    if (forced && net.isIPv4(forced)) {
        return forced;
    }

    const candidates = [];
    for (const interfaceName of Object.keys(interfaces)) {
        const addresses = interfaces[interfaceName];
        if (!addresses) continue;

        for (const address of addresses) {
            if (address.family !== 'IPv4' && address.family !== 4) continue;
            if (address.internal) continue;
            const ip = address.address;
            let rank = 1;
            if (!isPrivateLanIp(ip) || ip.startsWith('169.254.')) rank = 3;
            else if (VIRTUAL_ADAPTER.test(interfaceName)) rank = 2;
            else if (PHYSICAL_ADAPTER.test(interfaceName)) rank = 0;
            candidates.push({ ip, rank });
        }
    }

    candidates.sort((a, b) => a.rank - b.rank);
    return candidates.length > 0 ? candidates[0].ip : '127.0.0.1';
}

module.exports = {
    normalizeIp,
    isLoopbackIp,
    isPrivateLanIp,
    getLocalIPAddress
};
