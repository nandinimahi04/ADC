const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execFile } = require('child_process');
const util = require('util');
const { v4: uuidv4 } = require('uuid');

const execFileAsync = util.promisify(execFile);

const legacyIdentityFile = path.join(__dirname, 'device-identity.json');

function getIdentityFilePath() {
    const dataDir = process.env.ADC_DATA_DIR
        ? path.resolve(process.env.ADC_DATA_DIR)
        : path.join(__dirname, '../../data');
    return path.join(dataDir, 'device-identity.json');
}

function runPowerShellSync(command) {
    return execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', command],
        {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 5000
        }
    ).trim();
}

async function runPowerShellAsync(command, timeout = 5000) {
    const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', command],
        {
            encoding: 'utf8',
            windowsHide: true,
            timeout
        }
    );
    return stdout.trim();
}

function getWindowsDeviceName() {
    if (process.env.COMPUTERNAME && process.env.COMPUTERNAME.trim()) {
        return process.env.COMPUTERNAME.trim();
    }

    return os.hostname();
}

async function getWindowsDeviceNameAsync() {
    if (process.env.COMPUTERNAME && process.env.COMPUTERNAME.trim()) {
        return process.env.COMPUTERNAME.trim();
    }

    return os.hostname();
}

function parseBatteryOutput(output) {
    const notAvailable = {
        hasBattery: false,
        batteryPercentage: null,
        isCharging: null
    };

    if (!output || output === 'null') {
        return notAvailable;
    }

    const parsed = JSON.parse(output);
    const battery = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!battery) {
        return notAvailable;
    }

    const batteryPercentage =
        typeof battery.EstimatedChargeRemaining === 'number'
            ? Math.min(Math.max(battery.EstimatedChargeRemaining, 0), 100)
            : null;

    const isCharging =
        typeof battery.BatteryStatus === 'number'
            ? battery.BatteryStatus !== 1
            : null;

    return {
        hasBattery: true,
        batteryPercentage,
        isCharging
    };
}

function getBatteryInfo() {
    try {
        const output = runPowerShellSync(
            '$b = Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1; ' +
            'if ($b) { $b | Select-Object EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress } ' +
            'else { "null" }'
        );
        return parseBatteryOutput(output);
    } catch (error) {
        console.error('Failed to get battery information:', error.message);
        return {
            hasBattery: false,
            batteryPercentage: null,
            isCharging: null
        };
    }
}

async function getBatteryInfoAsync() {
    try {
        const output = await runPowerShellAsync(
            '$b = Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1; ' +
            'if ($b) { $b | Select-Object EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress } ' +
            'else { "null" }'
        );
        return parseBatteryOutput(output);
    } catch (error) {
        console.error('Failed to get battery information (async):', error.message);
        return {
            hasBattery: false,
            batteryPercentage: null,
            isCharging: null
        };
    }
}

function sampleNodeCpuTimes() {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
        const t = cpu.times;
        idle += t.idle;
        total += t.user + t.nice + t.sys + t.idle + t.irq;
    }
    return { idle, total };
}

async function measureNodeCpuUtilizationAsync(delayMs = 150) {
    const start = sampleNodeCpuTimes();
    await new Promise(resolve => setTimeout(resolve, delayMs));
    const end = sampleNodeCpuTimes();

    const totalDiff = end.total - start.total;
    const idleDiff = end.idle - start.idle;

    if (totalDiff <= 0) {
        return 0;
    }

    const usage = ((totalDiff - idleDiff) / totalDiff) * 100;
    return Math.round(Math.min(Math.max(usage, 0), 100) * 10) / 10;
}

async function getCpuAndTempInfoAsync() {
    if (process.platform !== 'win32') {
        const utilization = await measureNodeCpuUtilizationAsync();
        return {
            utilization,
            temperature: null,
            unit: '°C'
        };
    }

    try {
        const psScript = `
            $cpu = $null
            try {
                $samples = (Get-Counter '\\Processor(_Total)\\% Processor Time' -ErrorAction Stop).CounterSamples
                if ($samples -and $samples.Count -gt 0) {
                    $cpu = [math]::Round($samples[0].CookedValue, 1)
                }
            } catch {}

            if ($null -eq $cpu) {
                try {
                    $avg = (Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop | Measure-Object -Property LoadPercentage -Average).Average
                    if ($null -ne $avg) {
                        $cpu = [math]::Round([double]$avg, 1)
                    }
                } catch {}
            }

            $temp = $null
            try {
                $thermal = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop |
                    Where-Object { $_.CurrentTemperature -gt 0 } |
                    Select-Object -First 1
                if ($thermal) {
                    $temp = [math]::Round(($thermal.CurrentTemperature / 10) - 273.15, 1)
                }
            } catch {}

            [PSCustomObject]@{
                cpuUtilization = $cpu
                cpuTemperature = $temp
            } | ConvertTo-Json -Compress
        `;

        const output = await runPowerShellAsync(psScript, 6000);
        const parsed = output ? JSON.parse(output) : {};

        let utilization =
            typeof parsed.cpuUtilization === 'number' && Number.isFinite(parsed.cpuUtilization)
                ? Math.min(Math.max(parsed.cpuUtilization, 0), 100)
                : null;

        if (utilization === null) {
            utilization = await measureNodeCpuUtilizationAsync();
        }

        const temperature =
            typeof parsed.cpuTemperature === 'number' && Number.isFinite(parsed.cpuTemperature)
                ? parsed.cpuTemperature
                : null;

        return {
            utilization,
            temperature,
            unit: '°C'
        };
    } catch (error) {
        console.error('Failed to query CPU/temperature via PowerShell:', error.message);
        const utilization = await measureNodeCpuUtilizationAsync();
        return {
            utilization,
            temperature: null,
            unit: '°C'
        };
    }
}

function getMemoryInfo() {
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    const usedBytes = Math.max(totalBytes - freeBytes, 0);

    return {
        totalMB: Math.round(totalBytes / 1024 / 1024),
        freeMB: Math.round(freeBytes / 1024 / 1024),
        usedMB: Math.round(usedBytes / 1024 / 1024)
    };
}

async function getSystemInfoAsync() {
    const [deviceName, battery, cpu] = await Promise.all([
        getWindowsDeviceNameAsync(),
        getBatteryInfoAsync(),
        getCpuAndTempInfoAsync()
    ]);

    return {
        deviceName,
        operatingSystem: process.platform === 'win32' ? 'Windows' : os.type(),
        hostname: os.hostname(),
        platform: process.platform,
        arch: os.arch(),
        uptimeSeconds: Math.floor(os.uptime()),
        hasBattery: battery.hasBattery,
        batteryPercentage: battery.batteryPercentage,
        isCharging: battery.isCharging,
        cpu,
        memory: getMemoryInfo()
    };
}

function getDeviceIdentity() {
    const persistentIdentityFile = getIdentityFilePath();
    fs.mkdirSync(path.dirname(persistentIdentityFile), { recursive: true });

    // Migrate legacy identity stored inside src/config so deviceId survives app updates.
    const sourceFile = fs.existsSync(persistentIdentityFile)
        ? persistentIdentityFile
        : (fs.existsSync(legacyIdentityFile) ? legacyIdentityFile : null);

    if (sourceFile) {
        try {
            const storedIdentity = JSON.parse(
                fs.readFileSync(sourceFile, 'utf8')
            );

            if (storedIdentity && typeof storedIdentity.deviceId === 'string' && storedIdentity.deviceId.trim()) {
                storedIdentity.deviceName = getWindowsDeviceName();

                fs.writeFileSync(
                    persistentIdentityFile,
                    JSON.stringify(storedIdentity, null, 4)
                );

                return storedIdentity;
            }
        } catch (error) {
            console.error('Failed to read device identity:', error.message);
        }
    }

    const identity = {
        deviceId: uuidv4(),
        deviceName: getWindowsDeviceName()
    };

    fs.writeFileSync(
        persistentIdentityFile,
        JSON.stringify(identity, null, 4)
    );

    return identity;
}

module.exports = {
    getDeviceIdentity,
    getWindowsDeviceName,
    getBatteryInfo,
    getWindowsDeviceNameAsync,
    getBatteryInfoAsync,
    getCpuAndTempInfoAsync,
    getMemoryInfo,
    getSystemInfoAsync
};
