const {
    typeText,
    pressKey,
    keyDown,
    keyUp,
    pressCombination,
    moveMouse,
    clickMouse,
    doubleClickMouse,
    mouseDown,
    mouseUp,
    dragMouse,
    scrollMouse
} = require('../services/input.service');

const {
    getObjectBody,
    sendError
} = require('../utils/http.util');

async function handleTypeText(req, res) {
    try {
        const { text } = getObjectBody(req);
        const result = await typeText(text);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[INPUT TYPE] Error:', error);
        return sendError(res, error, 'Unable to type text.', 400);
    }
}

async function handlePressKey(req, res) {
    try {
        const { key, modifiers } = getObjectBody(req);
        const result = await pressKey(key, modifiers);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[INPUT KEY] Error:', error);
        return sendError(res, error, 'Unable to press key.', 400);
    }
}

async function handleKeyDown(req, res) {
    try {
        const { key } = getObjectBody(req);
        const result = await keyDown(key);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[INPUT KEY DOWN] Error:', error);
        return sendError(res, error, 'Unable to press key down.', 400);
    }
}

async function handleKeyUp(req, res) {
    try {
        const { key } = getObjectBody(req);
        const result = await keyUp(key);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[INPUT KEY UP] Error:', error);
        return sendError(res, error, 'Unable to release key.', 400);
    }
}

async function handleKeyCombination(req, res) {
    try {
        const { keys } = getObjectBody(req);
        const result = await pressCombination(keys);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[INPUT COMBINATION] Error:', error);
        return sendError(res, error, 'Unable to execute keyboard combination.', 400);
    }
}

async function handleMouseMove(req, res) {
    try {
        const body = getObjectBody(req);
        const result = await moveMouse(body);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[MOUSE MOVE] Error:', error);
        return sendError(res, error, 'Unable to move mouse.', 400);
    }
}

async function handleMouseClick(req, res) {
    try {
        const body = getObjectBody(req);
        const result = await clickMouse(body);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[MOUSE CLICK] Error:', error);
        return sendError(res, error, 'Unable to click mouse.', 400);
    }
}

async function handleMouseDoubleClick(req, res) {
    try {
        const body = getObjectBody(req);
        const result = await doubleClickMouse(body);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[MOUSE DOUBLE CLICK] Error:', error);
        return sendError(res, error, 'Unable to double-click mouse.', 400);
    }
}

async function handleMouseDown(req, res) {
    try {
        const { button = 'left' } = getObjectBody(req);
        const result = await mouseDown(button);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[MOUSE DOWN] Error:', error);
        return sendError(res, error, 'Unable to press mouse button.', 400);
    }
}

async function handleMouseUp(req, res) {
    try {
        const { button = 'left' } = getObjectBody(req);
        const result = await mouseUp(button);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[MOUSE UP] Error:', error);
        return sendError(res, error, 'Unable to release mouse button.', 400);
    }
}

async function handleMouseDrag(req, res) {
    try {
        const body = getObjectBody(req);
        const result = await dragMouse(body);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[MOUSE DRAG] Error:', error);
        return sendError(res, error, 'Unable to drag mouse.', 400);
    }
}

async function handleMouseScroll(req, res) {
    try {
        const body = getObjectBody(req);
        const result = await scrollMouse(body);

        return res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('[MOUSE SCROLL] Error:', error);
        return sendError(res, error, 'Unable to scroll mouse.', 400);
    }
}

module.exports = {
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
};
