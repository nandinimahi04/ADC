const express = require('express');

const {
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
} = require('../controllers/file.controller');

const {
    authenticateRequest
} = require('../middleware/auth.middleware');

const {
    sensitiveActionLimiter
} = require('../middleware/rate-limit.middleware');

const router = express.Router();

router.use(authenticateRequest);
router.use(sensitiveActionLimiter);

router.get('/allowed-roots', getRoots);
router.get('/drives', getDrives);
router.get('/list', getDirectory);
router.post('/open', open);
router.post('/close', close);
router.post('/folder', createFolder);
router.post('/rename', rename);
router.delete('/item', remove);
router.get('/search', search);
router.post('/copy', copy);
router.post('/move', move);

module.exports = router;
