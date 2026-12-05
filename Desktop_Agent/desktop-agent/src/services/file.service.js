const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const { HttpError } = require('../utils/http.util');
const { getSetting } = require('./database.service');

const openedProcesses = new Map();

const AGENT_ROOT = path.win32.resolve(path.join(__dirname, '../..')).toLowerCase();
const AGENT_PROTECTED_PATHS = [
    path.win32.resolve(path.join(__dirname, '../../data')).toLowerCase(),
    path.win32.resolve(path.join(__dirname, '../config')).toLowerCase(),
    path.win32.resolve(path.join(__dirname, '../../.env')).toLowerCase()
];

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

const PROTECTED_OS_PREFIXES = [
    '\\windows',
    '\\program files',
    '\\program files (x86)',
    '\\programdata',
    '\\system volume information',
    '\\$recycle.bin',
    '\\recovery',
    '\\boot'
];

const SENSITIVE_SUBPATH_FRAGMENTS = [
    '\\appdata\\roaming',
    '\\appdata\\locallow',
    '\\appdata\\local\\google',
    '\\appdata\\local\\microsoft',
    '\\appdata\\local\\mozilla',
    '\\appdata\\local\\brave',
    '\\appdata\\local\\opera',
    '\\appdata\\local\\vivaldi',
    '\\appdata\\local\\packages',
    '\\appdata\\local\\programs',
    '\\google\\chrome\\user data',
    '\\microsoft\\edge\\user data',
    '\\mozilla\\firefox\\profiles',
    '\\.ssh',
    '\\.gnupg',
    '\\.aws',
    '\\.azure',
    '\\.kube',
    '\\.docker'
];

const SENSITIVE_FILENAMES = new Set([
    '.env',
    '.git-credentials',
    '.npmrc',
    '.pypirc',
    '.netrc',
    'cookies',
    'cookies.sqlite',
    'login data',
    'web data',
    'local state',
    'key4.db',
    'logins.json',
    'ntuser.dat',
    'id_rsa',
    'id_dsa',
    'id_ecdsa',
    'id_ed25519',
    'credentials.json',
    'secrets.json'
]);

const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.pfx', '.p12', '.kdbx', '.jks']);

function isSubPathOrEqual(targetLower, baseLower) {
    const normalizedBase = baseLower.endsWith('\\') && baseLower.length > 3
        ? baseLower.slice(0, -1)
        : baseLower;
    return targetLower === normalizedBase || targetLower.startsWith(normalizedBase + '\\');
}

function isDriveRoot(resolvedPath) {
    return /^[a-z]:\\$/i.test(resolvedPath);
}

function isUserHomeRoot(resolvedPath) {
    const home = path.win32.resolve(os.homedir()).toLowerCase();
    return resolvedPath.toLowerCase() === home;
}

function parseConfiguredRoots(raw) {
    if (!raw || typeof raw !== 'string') {
        return [];
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return [];
    }
    if (trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                return parsed.map(item => String(item).trim()).filter(Boolean);
            }
        } catch {
            return [];
        }
    }
    return trimmed.split(';').map(item => item.trim()).filter(Boolean);
}

function getAllowedRoots() {
    let candidates = [];

    if (process.env.ADC_ALLOWED_DIRS && process.env.ADC_ALLOWED_DIRS.trim()) {
        candidates = parseConfiguredRoots(process.env.ADC_ALLOWED_DIRS);
    } else {
        const settingVal = getSetting('allowedDirectories');
        if (settingVal && settingVal.trim()) {
            candidates = parseConfiguredRoots(settingVal);
        }
    }

    if (candidates.length === 0) {
        const home = os.homedir();
        candidates = [
            path.join(home, 'Documents'),
            path.join(home, 'Desktop'),
            path.join(home, 'Downloads')
        ];
    }

    const resolvedRoots = [];
    const seen = new Set();

    for (const candidate of candidates) {
        try {
            const resolved = path.win32.resolve(candidate);
            if (isDriveRoot(resolved) || isUserHomeRoot(resolved)) {
                continue;
            }
            const real = fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
            const stat = fs.statSync(real);
            if (!stat.isDirectory()) {
                continue;
            }
            const lower = real.toLowerCase();
            if (!seen.has(lower)) {
                seen.add(lower);
                resolvedRoots.push(real);
            }
        } catch {
            // Skip non-existent or inaccessible candidate root.
        }
    }

    return resolvedRoots;
}

function assertNotAgentInternal(resolvedPath) {
    const lower = resolvedPath.toLowerCase();
    for (const protectedPath of AGENT_PROTECTED_PATHS) {
        if (isSubPathOrEqual(lower, protectedPath)) {
            throw new HttpError(403, 'Access to Desktop Agent internal files is forbidden.');
        }
    }
    if (isSubPathOrEqual(lower, AGENT_ROOT)) {
        throw new HttpError(403, 'Access to Desktop Agent directory is forbidden.');
    }
}

function isSensitivePath(resolvedPath) {
    const lower = resolvedPath.toLowerCase();
    const withTrailing = lower.endsWith('\\') ? lower : `${lower}\\`;

    if (isSubPathOrEqual(lower, AGENT_ROOT)) {
        return true;
    }

    for (const protectedPath of AGENT_PROTECTED_PATHS) {
        if (isSubPathOrEqual(lower, protectedPath)) {
            return true;
        }
    }

    const withoutDrive = lower.slice(2);
    for (const osPrefix of PROTECTED_OS_PREFIXES) {
        if (withoutDrive === osPrefix || withoutDrive.startsWith(osPrefix + '\\')) {
            return true;
        }
    }

    for (const fragment of SENSITIVE_SUBPATH_FRAGMENTS) {
        if (withTrailing.includes(fragment) || lower.endsWith(fragment.replace(/\\$/, ''))) {
            return true;
        }
    }

    const baseName = path.win32.basename(lower);
    if (
        SENSITIVE_FILENAMES.has(baseName) ||
        baseName.startsWith('.env.')
    ) {
        return true;
    }

    const ext = path.win32.extname(baseName);
    if (SENSITIVE_EXTENSIONS.has(ext)) {
        return true;
    }

    return false;
}

function assertNotSensitivePath(resolvedPath) {
    if (isSensitivePath(resolvedPath)) {
        throw new HttpError(403, 'Access to protected system or sensitive credential paths is forbidden.');
    }
}

function assertInsideAllowedRoots(canonicalPath, allowedRoots = getAllowedRoots()) {
    if (!allowedRoots || allowedRoots.length === 0) {
        throw new HttpError(403, 'No allowed file directories are configured.');
    }

    const lower = canonicalPath.toLowerCase();
    const matched = allowedRoots.some(root => isSubPathOrEqual(lower, root.toLowerCase()));
    if (!matched) {
        throw new HttpError(403, 'Access outside allowed directories is forbidden.');
    }
}

async function resolveCanonicalPath(targetPath, { rejectSymlinkTarget = true } = {}) {
    const cleaned = cleanPath(targetPath);
    assertNotSensitivePath(cleaned);

    let probe = cleaned;
    const trailingSegments = [];

    while (true) {
        try {
            const lstat = await fsp.lstat(probe);
            if (rejectSymlinkTarget && probe.toLowerCase() === cleaned.toLowerCase() && lstat.isSymbolicLink()) {
                throw new HttpError(403, 'Symbolic links and junctions are not permitted.');
            }
            const realBase = await fsp.realpath(probe);
            const canonical = trailingSegments.length > 0
                ? path.win32.join(realBase, ...trailingSegments)
                : realBase;

            assertNotSensitivePath(canonical);
            assertInsideAllowedRoots(canonical);
            return canonical;
        } catch (error) {
            if (error instanceof HttpError) {
                throw error;
            }
            if (!error || error.code !== 'ENOENT') {
                throw mapFsError(error, 'Unable to resolve target path.');
            }

            const parent = path.win32.dirname(probe);
            if (!parent || parent === probe) {
                throw new HttpError(404, 'Parent directory not found.');
            }
            trailingSegments.unshift(path.win32.basename(probe));
            probe = parent;
        }
    }
}

function assertSafeForWriteOrOpen(resolvedPath) {
    assertNotAgentInternal(resolvedPath);
    assertNotSensitivePath(resolvedPath);

    if (isDriveRoot(resolvedPath)) {
        throw new HttpError(403, 'This operation is not allowed on a drive root.');
    }
    if (isUserHomeRoot(resolvedPath)) {
        throw new HttpError(403, 'This operation is not allowed on the user home root.');
    }
}

function assertNotAllowedRootSelf(resolvedPath) {
    const lower = resolvedPath.toLowerCase();
    const roots = getAllowedRoots();
    if (roots.some(r => r.toLowerCase() === lower)) {
        throw new HttpError(403, 'Modifying or deleting a configured allowed root directory is forbidden.');
    }
}

function validateItemName(name, label = 'Name') {
    if (typeof name !== 'string' || !name.trim()) {
        throw new HttpError(400, `${label} is required.`);
    }

    const trimmed = name.trim();
    if (trimmed.length > 255) {
        throw new HttpError(400, `${label} must not exceed 255 characters.`);
    }

    if (
        trimmed === '.' ||
        trimmed === '..' ||
        /[\x00-\x1f<>:"/\\|?*]/.test(trimmed) ||
        /[. ]$/.test(trimmed) ||
        RESERVED_WINDOWS_NAMES.test(trimmed)
    ) {
        throw new HttpError(400, `Invalid ${label.toLowerCase()}.`);
    }

    return trimmed;
}

function cleanPath(input) {
    if (typeof input !== 'string' || !input.trim()) {
        throw new HttpError(400, 'File path is required.');
    }

    const raw = input.trim();

    if (/[\x00-\x1f]/.test(raw)) {
        throw new HttpError(400, 'Invalid characters in file path.');
    }

    // Reject UNC network paths and Win32 device namespace paths.
    if (raw.startsWith('\\\\') || raw.startsWith('//')) {
        throw new HttpError(403, 'Network and device paths are not allowed.');
    }

    // Require an absolute Windows drive path (e.g., C:\...).
    if (!/^[A-Za-z]:[\\/]/.test(raw)) {
        throw new HttpError(400, 'An absolute drive path (e.g. C:\\...) is required.');
    }

    // Reject NTFS Alternate Data Streams (e.g. C:\folder\file.txt:stream).
    if (raw.slice(2).includes(':')) {
        throw new HttpError(400, 'Alternate data streams are not allowed.');
    }

    // Reject any traversal segments before normalization.
    const rawSegments = raw.slice(3).split(/[\\/]+/).filter(Boolean);
    for (const segment of rawSegments) {
        if (segment === '.' || segment === '..') {
            throw new HttpError(403, 'Path traversal segments are not allowed.');
        }
        if (RESERVED_WINDOWS_NAMES.test(segment) || /[<>"|?*]/.test(segment)) {
            throw new HttpError(400, 'Path contains invalid or reserved names.');
        }
    }

    const resolved = path.win32.resolve(raw);
    assertNotAgentInternal(resolved);
    return resolved;
}

function mapFsError(error, fallbackMessage) {
    if (error instanceof HttpError) {
        return error;
    }

    switch (error && error.code) {
        case 'ENOENT':
            return new HttpError(404, 'File or directory not found.');
        case 'ENOTDIR':
            return new HttpError(400, 'Path is not a directory.');
        case 'EISDIR':
            return new HttpError(400, 'Target is a directory.');
        case 'EEXIST':
            return new HttpError(409, 'A file or folder with that name already exists.');
        case 'EACCES':
        case 'EPERM':
            return new HttpError(403, 'Permission denied.');
        case 'EBUSY':
            return new HttpError(409, 'Item is currently in use by another process.');
        default:
            return new HttpError(400, (error && error.message) || fallbackMessage);
    }
}

function getItemName(itemPath) {
    return path.win32.basename(itemPath) || itemPath;
}

function runPowerShell(script, extraEnv = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(
            'powershell.exe',
            [
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy',
                'Bypass',
                '-Command',
                script
            ],
            {
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
                shell: false,
                env: {
                    ...process.env,
                    ...extraEnv
                }
            }
        );

        let stdout = '';
        let stderr = '';

        child.stdout.on('data', chunk => {
            stdout += chunk.toString();
        });

        child.stderr.on('data', chunk => {
            stderr += chunk.toString();
        });

        child.once('error', reject);

        child.once('close', code => {
            if (code === 0) {
                return resolve(stdout.trim());
            }

            reject(
                new Error(stderr.trim() || 'Windows operation failed')
            );
        });
    });
}

async function listDrives() {
    const roots = getAllowedRoots();
    const seen = new Set();
    const drives = [];

    for (const root of roots) {
        const parsed = path.win32.parse(root);
        const driveRoot = parsed.root || root;
        const key = driveRoot.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            drives.push({ name: driveRoot, path: driveRoot });
        }
    }

    drives.sort((a, b) => a.path.localeCompare(b.path));
    return drives;
}

async function listDirectory(inputPath) {
    const directoryPath = await resolveCanonicalPath(inputPath);

    let stat;
    try {
        stat = await fsp.lstat(directoryPath);
    } catch (error) {
        throw mapFsError(error, 'Unable to access directory.');
    }

    if (stat.isSymbolicLink()) {
        throw new HttpError(403, 'Symbolic links and junctions are not permitted.');
    }

    if (!stat.isDirectory()) {
        throw new HttpError(400, 'Path is not a directory.');
    }

    let entries;
    try {
        entries = await fsp.readdir(directoryPath, { withFileTypes: true });
    } catch (error) {
        throw mapFsError(error, 'Unable to read directory.');
    }

    const items = [];
    for (const entry of entries) {
        if (entry.isSymbolicLink()) {
            continue;
        }

        const fullPath = path.win32.join(directoryPath, entry.name);
        if (isSensitivePath(fullPath)) {
            continue;
        }

        try {
            const itemStat = await fsp.lstat(fullPath);
            if (itemStat.isSymbolicLink()) {
                continue;
            }
            const realChild = await fsp.realpath(fullPath);
            if (isSensitivePath(realChild)) {
                continue;
            }
            assertInsideAllowedRoots(realChild);

            items.push({
                name: entry.name,
                path: realChild,
                type: itemStat.isDirectory() ? 'directory' : 'file',
                size: itemStat.isFile() ? itemStat.size : 0,
                modifiedAt: itemStat.mtime.toISOString()
            });
        } catch {
            // Skip inaccessible, sensitive, or out-of-bounds entries.
        }
    }

    items.sort((a, b) => {
        if (a.type !== b.type) {
            return a.type === 'directory' ? -1 : 1;
        }
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    const parent = path.win32.dirname(directoryPath);
    const allowedRoots = getAllowedRoots();
    const parentAllowed = parent && parent !== directoryPath &&
        allowedRoots.some(r => isSubPathOrEqual(parent.toLowerCase(), r.toLowerCase()));

    return {
        path: directoryPath,
        parentPath: parentAllowed ? parent : null,
        items
    };
}

async function openFile(inputPath) {
    const filePath = await resolveCanonicalPath(inputPath);
    assertSafeForWriteOrOpen(filePath);

    let stat;
    try {
        stat = await fsp.lstat(filePath);
    } catch (error) {
        throw mapFsError(error, 'File not found.');
    }

    if (stat.isSymbolicLink()) {
        throw new HttpError(403, 'Opening symbolic links or junctions is forbidden.');
    }

    if (!stat.isFile()) {
        throw new HttpError(400, 'Only files can be opened.');
    }

    // Re-resolve canonical realpath immediately before launch.
    const realPath = await resolveCanonicalPath(filePath);
    assertSafeForWriteOrOpen(realPath);

    const output = await runPowerShell(
        '$p = Start-Process -LiteralPath $env:ADC_FILE_PATH -PassThru; ' +
        'if ($p) { Write-Output $p.Id } else { Write-Output "" }',
        { ADC_FILE_PATH: realPath }
    );

    const pid = Number(output.trim());
    const hasPid = Number.isInteger(pid) && pid > 0;

    if (hasPid) {
        openedProcesses.set(realPath.toLowerCase(), {
            pid,
            path: realPath,
            openedAt: new Date().toISOString()
        });
    }

    return {
        path: realPath,
        pid: hasPid ? pid : null,
        message: `${getItemName(realPath)} opened successfully`
    };
}

async function closeFile(inputPath) {
    const filePath = await resolveCanonicalPath(inputPath);
    const key = filePath.toLowerCase();

    const opened = openedProcesses.get(key);

    if (!opened) {
        throw new HttpError(409, 'This file was not opened by the Desktop Agent.');
    }

    const output = await runPowerShell(
        '$p = Get-Process -Id ([int]$env:ADC_PID) -ErrorAction SilentlyContinue; ' +
        'if (-not $p) { Write-Output "not-running"; exit 0 }; ' +
        'if ($p.MainWindowHandle -eq 0) { Write-Output "no-window"; exit 0 }; ' +
        'if ($p.CloseMainWindow()) { Write-Output "closed" } ' +
        'else { Write-Output "close-failed" }',
        { ADC_PID: String(opened.pid) }
    );

    if (output === 'not-running') {
        openedProcesses.delete(key);
        return {
            path: filePath,
            message: `${getItemName(filePath)} was already closed`
        };
    }

    if (output !== 'closed') {
        throw new HttpError(
            409,
            'Unable to close the application window for this file'
        );
    }

    openedProcesses.delete(key);

    return {
        path: filePath,
        message: `${getItemName(filePath)} closed successfully`
    };
}

async function createFolder(inputPath, name) {
    const directoryPath = await resolveCanonicalPath(inputPath);
    assertSafeForWriteOrOpen(directoryPath);
    const folderName = validateItemName(name, 'Folder name');

    let parentStat;
    try {
        parentStat = await fsp.lstat(directoryPath);
    } catch (error) {
        throw mapFsError(error, 'Parent directory not found.');
    }

    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
        throw new HttpError(400, 'Parent path is not a valid directory.');
    }

    const candidateFolderPath = path.win32.join(directoryPath, folderName);
    const folderPath = await resolveCanonicalPath(candidateFolderPath);
    assertSafeForWriteOrOpen(folderPath);

    try {
        await fsp.mkdir(folderPath, { recursive: false });
    } catch (error) {
        throw mapFsError(error, 'Unable to create folder.');
    }

    return {
        path: folderPath,
        message: `${folderName} created successfully`
    };
}

async function renameItem(inputPath, newName) {
    const oldPath = await resolveCanonicalPath(inputPath);
    assertSafeForWriteOrOpen(oldPath);
    assertNotAllowedRootSelf(oldPath);
    const name = validateItemName(newName, 'New name');

    let oldStat;
    try {
        oldStat = await fsp.lstat(oldPath);
    } catch (error) {
        throw mapFsError(error, 'Item not found.');
    }

    if (oldStat.isSymbolicLink()) {
        throw new HttpError(403, 'Renaming symbolic links or junctions is forbidden.');
    }

    const candidateNewPath = path.win32.join(path.win32.dirname(oldPath), name);
    const newPath = await resolveCanonicalPath(candidateNewPath);
    assertSafeForWriteOrOpen(newPath);
    assertNotAllowedRootSelf(newPath);

    if (oldPath.toLowerCase() !== newPath.toLowerCase()) {
        try {
            await fsp.lstat(newPath);
            throw new HttpError(409, 'An item with the new name already exists.');
        } catch (error) {
            if (error instanceof HttpError) {
                throw error;
            }
            if (error && error.code !== 'ENOENT') {
                throw mapFsError(error, 'Unable to verify target path.');
            }
        }
    }

    // Re-validate immediately before rename.
    const verifiedOldPath = await resolveCanonicalPath(oldPath);
    const verifiedNewPath = await resolveCanonicalPath(newPath);

    try {
        await fsp.rename(verifiedOldPath, verifiedNewPath);
    } catch (error) {
        throw mapFsError(error, 'Unable to rename item.');
    }

    const oldKey = verifiedOldPath.toLowerCase();
    const opened = openedProcesses.get(oldKey);

    if (opened) {
        openedProcesses.delete(oldKey);
        opened.path = verifiedNewPath;
        openedProcesses.set(verifiedNewPath.toLowerCase(), opened);
    }

    return {
        oldPath: verifiedOldPath,
        path: verifiedNewPath,
        message: `${getItemName(verifiedOldPath)} renamed successfully`
    };
}

async function deleteItem(inputPath, { beforeDelete } = {}) {
    const itemPath = await resolveCanonicalPath(inputPath);
    assertSafeForWriteOrOpen(itemPath);
    assertNotAllowedRootSelf(itemPath);

    let stat;
    try {
        stat = await fsp.lstat(itemPath);
    } catch (error) {
        throw mapFsError(error, 'Item not found.');
    }

    if (stat.isSymbolicLink()) {
        throw new HttpError(403, 'Deleting symbolic links or junctions is forbidden.');
    }

    // Re-validate canonical path immediately before destructive deletion.
    const verifiedPath = await resolveCanonicalPath(itemPath);
    assertSafeForWriteOrOpen(verifiedPath);
    assertNotAllowedRootSelf(verifiedPath);

    if (typeof beforeDelete === 'function') {
        await beforeDelete(verifiedPath);
    }

    try {
        if (stat.isDirectory()) {
            await fsp.rm(verifiedPath, { recursive: true, force: false });
        } else {
            await fsp.unlink(verifiedPath);
        }
    } catch (error) {
        throw mapFsError(error, 'Unable to delete item.');
    }

    openedProcesses.delete(verifiedPath.toLowerCase());

    return {
        path: verifiedPath,
        message: `${getItemName(verifiedPath)} deleted successfully`
    };
}

// ============================================================
// SEARCH, COPY, MOVE (Phase 2)
// Same rules as the other operations: allowed roots only, no symbolic
// links or junctions, no sensitive or Desktop Agent files, never overwrite.
// ============================================================

const SEARCH_MAX_RESULTS = 50;
const SEARCH_MAX_DEPTH = 6;
const SEARCH_MAX_ENTRIES = 20000;
const SEARCH_TIME_LIMIT_MS = 8000;
const COPY_MAX_BYTES = 2 * 1024 * 1024 * 1024;

function validateSearchQuery(rawQuery) {
    if (typeof rawQuery !== 'string' || !rawQuery.trim()) {
        throw new HttpError(400, 'Search text is required.');
    }
    const query = rawQuery.trim();
    if (query.length > 100) {
        throw new HttpError(400, 'Search text is too long (100 characters maximum).');
    }
    if (/[\x00-\x1f\\/:*?"<>|]/.test(query)) {
        throw new HttpError(400, 'Search text cannot contain \\ / : * ? " < > | or control characters.');
    }
    return query;
}

/**
 * Finds files and folders whose name contains `query`, inside one allowed
 * folder (or all of them). Bounded by depth, entries scanned, results and time.
 */
async function searchFiles(inputPath, rawQuery) {
    const query = validateSearchQuery(rawQuery);
    const needle = query.toLowerCase();

    let scopes;
    if (inputPath !== undefined && inputPath !== null && String(inputPath).trim()) {
        const scope = await resolveCanonicalPath(inputPath);
        let stat;
        try {
            stat = await fsp.lstat(scope);
        } catch (error) {
            throw mapFsError(error, 'Folder not found.');
        }
        if (stat.isSymbolicLink()) {
            throw new HttpError(403, 'Symbolic links and junctions are not permitted.');
        }
        if (!stat.isDirectory()) {
            throw new HttpError(400, 'Search location must be a folder.');
        }
        scopes = [scope];
    } else {
        scopes = getAllowedRoots();
        if (scopes.length === 0) {
            throw new HttpError(403, 'No allowed file directories are configured.');
        }
    }

    const deadline = Date.now() + SEARCH_TIME_LIMIT_MS;
    const items = [];
    let scanned = 0;
    let truncated = false;

    const queue = scopes.map(dir => ({ dir, depth: 0 }));
    while (queue.length > 0) {
        if (items.length >= SEARCH_MAX_RESULTS || scanned >= SEARCH_MAX_ENTRIES || Date.now() > deadline) {
            truncated = true;
            break;
        }
        const { dir, depth } = queue.shift();
        let entries;
        try {
            entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch {
            continue; // inaccessible folder
        }
        for (const entry of entries) {
            scanned++;
            if (entry.isSymbolicLink()) continue;
            const fullPath = path.win32.join(dir, entry.name);
            if (isSensitivePath(fullPath)) continue;
            let stat;
            try {
                stat = await fsp.lstat(fullPath);
            } catch {
                continue;
            }
            if (stat.isSymbolicLink()) continue;
            const isDirectory = stat.isDirectory();
            if (entry.name.toLowerCase().includes(needle)) {
                items.push({
                    name: entry.name,
                    path: fullPath,
                    type: isDirectory ? 'directory' : 'file',
                    size: stat.isFile() ? stat.size : 0,
                    modifiedAt: stat.mtime.toISOString()
                });
                if (items.length >= SEARCH_MAX_RESULTS) {
                    truncated = true;
                    break;
                }
            }
            if (isDirectory && depth + 1 < SEARCH_MAX_DEPTH) {
                queue.push({ dir: fullPath, depth: depth + 1 });
            }
        }
    }

    return { query, scope: scopes, items, truncated };
}

/** An existing, real folder inside the allowed roots. */
async function resolveDestinationFolder(destination) {
    if (typeof destination !== 'string' || !destination.trim()) {
        throw new HttpError(400, 'Destination folder is required.');
    }
    const folder = await resolveCanonicalPath(destination);
    assertNotAgentInternal(folder);
    let stat;
    try {
        stat = await fsp.lstat(folder);
    } catch (error) {
        throw mapFsError(error, 'Destination folder not found.');
    }
    if (stat.isSymbolicLink()) {
        throw new HttpError(403, 'Symbolic links and junctions are not permitted.');
    }
    if (!stat.isDirectory()) {
        throw new HttpError(400, 'Destination must be a folder.');
    }
    return folder;
}

async function assertTargetFree(targetPath) {
    try {
        await fsp.lstat(targetPath);
    } catch (error) {
        if (error && error.code === 'ENOENT') return;
        throw mapFsError(error, 'Unable to verify target path.');
    }
    throw new HttpError(409, `An item named ${getItemName(targetPath)} already exists in the destination folder.`);
}

/** Copies one file into a folder. Never overwrites; folders are not copied. */
async function copyItem(inputPath, destination) {
    const source = await resolveCanonicalPath(inputPath);
    assertSafeForWriteOrOpen(source);
    let stat;
    try {
        stat = await fsp.lstat(source);
    } catch (error) {
        throw mapFsError(error, 'File not found.');
    }
    if (stat.isSymbolicLink()) {
        throw new HttpError(403, 'Copying symbolic links or junctions is forbidden.');
    }
    if (!stat.isFile()) {
        throw new HttpError(400, 'Only files can be copied.');
    }
    if (stat.size > COPY_MAX_BYTES) {
        throw new HttpError(413, 'Files larger than 2 GB cannot be copied remotely.');
    }

    const folder = await resolveDestinationFolder(destination);
    const target = await resolveCanonicalPath(path.win32.join(folder, path.win32.basename(source)));
    assertSafeForWriteOrOpen(target);
    if (target.toLowerCase() === source.toLowerCase()) {
        throw new HttpError(409, 'The file is already in that folder.');
    }
    await assertTargetFree(target);

    const verifiedSource = await resolveCanonicalPath(source);
    try {
        await fsp.copyFile(verifiedSource, target, fs.constants.COPYFILE_EXCL);
    } catch (error) {
        if (error && error.code === 'EEXIST') {
            throw new HttpError(409, `An item named ${getItemName(target)} already exists in the destination folder.`);
        }
        throw mapFsError(error, 'Unable to copy file.');
    }

    return {
        sourcePath: verifiedSource,
        path: target,
        message: `${getItemName(verifiedSource)} copied to ${folder}`
    };
}

/**
 * Moves a file or folder into another folder. Never overwrites.
 * `beforeMove(sourcePath, destinationFolder)` runs after all checks and
 * before anything changes (used for the confirmation challenge).
 */
async function moveItem(inputPath, destination, { beforeMove } = {}) {
    const source = await resolveCanonicalPath(inputPath);
    assertSafeForWriteOrOpen(source);
    assertNotAllowedRootSelf(source);
    let stat;
    try {
        stat = await fsp.lstat(source);
    } catch (error) {
        throw mapFsError(error, 'Item not found.');
    }
    if (stat.isSymbolicLink()) {
        throw new HttpError(403, 'Moving symbolic links or junctions is forbidden.');
    }

    const folder = await resolveDestinationFolder(destination);
    const target = await resolveCanonicalPath(path.win32.join(folder, path.win32.basename(source)));
    assertSafeForWriteOrOpen(target);
    if (target.toLowerCase() === source.toLowerCase()) {
        throw new HttpError(409, 'The item is already in that folder.');
    }
    if (stat.isDirectory() && isSubPathOrEqual(folder.toLowerCase(), source.toLowerCase())) {
        throw new HttpError(400, 'A folder cannot be moved into itself.');
    }
    await assertTargetFree(target);

    if (typeof beforeMove === 'function') {
        beforeMove(source, folder);
    }

    const verifiedSource = await resolveCanonicalPath(source);
    const verifiedTarget = await resolveCanonicalPath(target);
    await assertTargetFree(verifiedTarget);

    try {
        await fsp.rename(verifiedSource, verifiedTarget);
    } catch (error) {
        if (error && error.code === 'EXDEV') {
            if (!stat.isFile()) {
                throw new HttpError(400, 'Folders cannot be moved between drives. Copy the files instead.');
            }
            try {
                await fsp.copyFile(verifiedSource, verifiedTarget, fs.constants.COPYFILE_EXCL);
                await fsp.unlink(verifiedSource);
            } catch (copyError) {
                throw mapFsError(copyError, 'Unable to move file.');
            }
        } else {
            throw mapFsError(error, 'Unable to move item.');
        }
    }

    const oldKey = verifiedSource.toLowerCase();
    const opened = openedProcesses.get(oldKey);
    if (opened) {
        openedProcesses.delete(oldKey);
        opened.path = verifiedTarget;
        openedProcesses.set(verifiedTarget.toLowerCase(), opened);
    }

    return {
        oldPath: verifiedSource,
        path: verifiedTarget,
        message: `${getItemName(verifiedSource)} moved to ${folder}`
    };
}

module.exports = {
    cleanPath,
    validateItemName,
    getAllowedRoots,
    isSensitivePath,
    resolveCanonicalPath,
    listDrives,
    listDirectory,
    openFile,
    closeFile,
    createFolder,
    renameItem,
    deleteItem,
    searchFiles,
    copyItem,
    moveItem
};
