const {
    cleanPath,
    getAllowedRoots,
    listDrives,
    listDirectory,
    openFile,
    closeFile,
    createFolder: createFolderOperation,
    renameItem,
    deleteItem,
    searchFiles,
    copyItem,
    moveItem
} = require('../services/file.service');

const {
    assertOperationConfirmed
} = require('../services/confirmation.service');

const {
    addCommandHistory
} = require('../services/database.service');

const {
    getObjectBody,
    sendError
} = require('../utils/http.util');

function record(command, status, message) {
    addCommandHistory('file', command, status, message);
}

async function getDrives(req, res) {
    try {
        const drives = await listDrives();

        return res.json({
            success: true,
            data: { drives }
        });
    } catch (error) {
        record('drives', 'failed', error.message);
        return sendError(res, error, 'Unable to list drives', 500);
    }
}

async function getDirectory(req, res) {
    try {
        const result = await listDirectory(req.query?.path);

        return res.json({
            success: true,
            data: result
        });
    } catch (error) {
        record(`list:${req.query?.path || ''}`, 'failed', error.message);
        return sendError(res, error, 'Unable to list directory', 400);
    }
}

async function open(req, res) {
    const body = getObjectBody(req);
    try {
        const result = await openFile(body.path);

        record(`open:${result.path}`, 'success', result.message);

        return res.json({
            success: true,
            message: result.message,
            data: result
        });
    } catch (error) {
        record(`open:${body.path || ''}`, 'failed', error.message);
        return sendError(res, error, 'Unable to open file', 400);
    }
}

async function close(req, res) {
    const body = getObjectBody(req);
    try {
        if (req.device && typeof body.path === 'string' && body.path.trim()) {
            assertOperationConfirmed(req, 'files.close', { path: cleanPath(body.path) });
        }
        const result = await closeFile(body.path);

        record(`close:${result.path}`, 'success', result.message);

        return res.json({
            success: true,
            message: result.message,
            data: result
        });
    } catch (error) {
        record(`close:${body.path || ''}`, 'failed', error.message);
        return sendError(res, error, 'Unable to close file', 400);
    }
}

async function createFolder(req, res) {
    const body = getObjectBody(req);
    try {
        const result = await createFolderOperation(body.path, body.name);

        record(`mkdir:${result.path}`, 'success', result.message);

        return res.status(201).json({
            success: true,
            message: result.message,
            data: result
        });
    } catch (error) {
        record(`mkdir:${body.path || ''}`, 'failed', error.message);
        return sendError(res, error, 'Unable to create folder', 400);
    }
}

async function rename(req, res) {
    const body = getObjectBody(req);
    try {
        const result = await renameItem(body.path, body.newName);

        record(`rename:${result.oldPath}`, 'success', result.message);

        return res.json({
            success: true,
            message: result.message,
            data: result
        });
    } catch (error) {
        record(`rename:${body.path || ''}`, 'failed', error.message);
        return sendError(res, error, 'Unable to rename item', 400);
    }
}

async function remove(req, res) {
    const body = getObjectBody(req);
    const targetPath = body.path !== undefined ? body.path : req.query?.path;

    try {
        const result = await deleteItem(targetPath, {
            beforeDelete: (verifiedPath) => {
                if (req.device) {
                    assertOperationConfirmed(req, 'files.delete', { path: verifiedPath });
                }
            }
        });

        record(`delete:${result.path}`, 'success', result.message);

        return res.json({
            success: true,
            message: result.message,
            data: result
        });
    } catch (error) {
        record(`delete:${targetPath || ''}`, 'failed', error.message);
        return sendError(res, error, 'Unable to delete item', 400);
    }
}

async function search(req, res) {
    try {
        const result = await searchFiles(req.query?.path, req.query?.query);
        return res.json({
            success: true,
            data: result
        });
    } catch (error) {
        // The search text itself is not recorded.
        record('search', 'failed', error.message);
        return sendError(res, error, 'Unable to search files', 400);
    }
}

async function copy(req, res) {
    const body = getObjectBody(req);
    try {
        const result = await copyItem(body.path, body.destination);
        record(`copy:${result.sourcePath}`, 'success', result.message);
        return res.status(201).json({
            success: true,
            message: result.message,
            data: result
        });
    } catch (error) {
        record(`copy:${body.path || ''}`, 'failed', error.message);
        return sendError(res, error, 'Unable to copy file', 400);
    }
}

async function move(req, res) {
    const body = getObjectBody(req);
    try {
        const result = await moveItem(body.path, body.destination, {
            beforeMove: (verifiedPath, verifiedFolder) => {
                if (req.device) {
                    assertOperationConfirmed(req, 'files.move', {
                        path: verifiedPath,
                        destination: verifiedFolder
                    });
                }
            }
        });
        record(`move:${result.oldPath}`, 'success', result.message);
        return res.json({
            success: true,
            message: result.message,
            data: result
        });
    } catch (error) {
        record(`move:${body.path || ''}`, 'failed', error.message);
        return sendError(res, error, 'Unable to move item', 400);
    }
}

function getRoots(req, res) {
    try {
        const roots = getAllowedRoots();
        return res.json({
            success: true,
            data: { roots }
        });
    } catch (error) {
        return sendError(res, error, 'Unable to list allowed directories', 500);
    }
}

module.exports = {
    getRoots,
    getDrives,
    getDirectory,
    open,
    close,
    createFolder,
    rename,
    remove,
    search,
    copy,
    move
};
