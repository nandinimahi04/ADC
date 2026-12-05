const express = require('express');

const {
    handleTypeText,
    handlePressKey,
    handleKeyDown,
    handleKeyUp,
    handleKeyCombination,
    handleMouseMove,
    handleMouseClick,
    handleMouseDoubleClick,
    handleMouseDown,
    handleMouseUp,
    handleMouseDrag,
    handleMouseScroll
} = require('../controllers/input.controller');

const {
    authenticateRequest
} = require('../middleware/auth.middleware');

const {
    inputActionLimiter
} = require('../middleware/rate-limit.middleware');

const router = express.Router();

router.use(authenticateRequest);
router.use(inputActionLimiter);

/* Keyboard */
router.post('/keyboard/type', handleTypeText);
router.post('/keyboard/press', handlePressKey);
router.post('/keyboard/down', handleKeyDown);
router.post('/keyboard/up', handleKeyUp);
router.post('/keyboard/combination', handleKeyCombination);

/* Mouse */
router.post('/mouse/move', handleMouseMove);
router.post('/mouse/click', handleMouseClick);
router.post('/mouse/double-click', handleMouseDoubleClick);
router.post('/mouse/down', handleMouseDown);
router.post('/mouse/up', handleMouseUp);
router.post('/mouse/drag', handleMouseDrag);
router.post('/mouse/scroll', handleMouseScroll);

module.exports = router;
