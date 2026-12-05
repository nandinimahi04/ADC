const express = require('express');

const {
    getDevice
} = require('../controllers/device.controller');

const {
    authenticateRequest
} = require('../middleware/auth.middleware');

const router = express.Router();

router.use(authenticateRequest);

router.get('/', getDevice);

module.exports = router;
