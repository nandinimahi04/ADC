const {
    mouse,
    keyboard,
    Button,
    Key,
    Point
} = require('@nut-tree-fork/nut-js');

const { HttpError } = require('../utils/http.util');

/* =========================================================
   SPEED
   nut-js waits 300 ms between events by default.
========================================================= */

keyboard.config.autoDelayMs = 0;
mouse.config.autoDelayMs = 0;

/* =========================================================
   KEY MAP
========================================================= */

const MODIFIER_NAMES = new Set([
    'shift', 'leftshift', 'rightshift',
    'ctrl', 'control', 'leftctrl', 'leftcontrol', 'rightctrl', 'rightcontrol',
    'alt', 'leftalt', 'rightalt',
    'win', 'windows', 'leftwin', 'rightwin',
    'meta', 'leftmeta', 'rightmeta',
    'super', 'leftsuper', 'rightsuper',
    'cmd', 'leftcmd', 'rightcmd',
    'fn'
]);

const KEY_MAP = {
    backspace: Key.Backspace,
    tab: Key.Tab,
    enter: Key.Enter,
    return: Key.Return,
    escape: Key.Escape,
    esc: Key.Escape,
    space: Key.Space,
    spacebar: Key.Space,

    up: Key.Up,
    down: Key.Down,
    left: Key.Left,
    right: Key.Right,
    arrowup: Key.Up,
    arrowdown: Key.Down,
    arrowleft: Key.Left,
    arrowright: Key.Right,

    home: Key.Home,
    end: Key.End,
    pageup: Key.PageUp,
    pgup: Key.PageUp,
    page_up: Key.PageUp,
    pagedown: Key.PageDown,
    pgdn: Key.PageDown,
    pgdown: Key.PageDown,
    page_down: Key.PageDown,

    insert: Key.Insert,
    ins: Key.Insert,
    delete: Key.Delete,
    del: Key.Delete,

    shift: Key.LeftShift,
    leftshift: Key.LeftShift,
    rightshift: Key.RightShift,

    ctrl: Key.LeftControl,
    control: Key.LeftControl,
    leftctrl: Key.LeftControl,
    leftcontrol: Key.LeftControl,
    rightctrl: Key.RightControl,
    rightcontrol: Key.RightControl,

    alt: Key.LeftAlt,
    leftalt: Key.LeftAlt,
    rightalt: Key.RightAlt,

    win: Key.LeftWin,
    windows: Key.LeftWin,
    leftwin: Key.LeftWin,
    rightwin: Key.RightWin,

    meta: Key.LeftMeta,
    leftmeta: Key.LeftMeta,
    rightmeta: Key.RightMeta,

    super: Key.LeftSuper,
    leftsuper: Key.LeftSuper,
    rightsuper: Key.RightSuper,

    cmd: Key.LeftCmd,
    leftcmd: Key.LeftCmd,
    rightcmd: Key.RightCmd,

    fn: Key.Fn,

    capslock: Key.CapsLock,
    caps: Key.CapsLock,
    caps_lock: Key.CapsLock,
    numlock: Key.NumLock,
    scrolllock: Key.ScrollLock,
    pause: Key.Pause,
    printscreen: Key.Print,
    prtsc: Key.Print,
    print: Key.Print,
    menu: Key.Menu,

    /* Punctuation & aliases */
    '`': Key.Grave,
    grave: Key.Grave,
    '-': Key.Minus,
    minus: Key.Minus,
    '=': Key.Equal,
    equal: Key.Equal,
    '[': Key.LeftBracket,
    ']': Key.RightBracket,
    '\\': Key.Backslash,
    backslash: Key.Backslash,
    ';': Key.Semicolon,
    "'": Key.Quote,
    ',': Key.Comma,
    comma: Key.Comma,
    '.': Key.Period,
    period: Key.Period,
    '/': Key.Slash,
    slash: Key.Slash,

    /* Numpad */
    add: Key.Add,
    subtract: Key.Subtract,
    multiply: Key.Multiply,
    divide: Key.Divide,
    decimal: Key.Decimal,

    /* Media */
    mute: Key.AudioMute,
    audiomute: Key.AudioMute,
    volumemute: Key.AudioMute,
    volumedown: Key.AudioVolDown,
    audiovoldown: Key.AudioVolDown,
    volumeup: Key.AudioVolUp,
    audiovolup: Key.AudioVolUp,
    audioplay: Key.AudioPlay,
    audiostop: Key.AudioStop,
    audiopause: Key.AudioPause,
    audioprev: Key.AudioPrev,
    audionext: Key.AudioNext
};

for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
    KEY_MAP[letter] = Key[letter.toUpperCase()];
}

for (const digit of '0123456789') {
    KEY_MAP[digit] = Key[`Num${digit}`];
    KEY_MAP[`numpad${digit}`] = Key[`NumPad${digit}`];
}

for (let i = 1; i <= 24; i++) {
    KEY_MAP[`f${i}`] = Key[`F${i}`];
}

for (const name of Object.keys(KEY_MAP)) {
    if (KEY_MAP[name] === undefined) {
        delete KEY_MAP[name];
    }
}

/* =========================================================
   MOUSE BUTTON MAP
========================================================= */

const BUTTON_MAP = {
    left: Button.LEFT,
    right: Button.RIGHT,
    middle: Button.MIDDLE
};

function normalizeKeyName(key) {
    if (typeof key !== 'string' || !key.trim()) {
        throw new HttpError(400, 'Keyboard key must be a non-empty string.');
    }
    return key.trim().toLowerCase();
}

function getKey(key) {
    const normalized = normalizeKeyName(key);

    if (KEY_MAP[normalized] !== undefined) {
        return KEY_MAP[normalized];
    }

    throw new HttpError(400, `Unsupported keyboard key: ${key}`);
}

function getButton(button = 'left') {
    if (typeof button !== 'string' || !button.trim()) {
        throw new HttpError(400, 'Mouse button must be a string.');
    }

    const normalized = button.trim().toLowerCase();

    if (BUTTON_MAP[normalized] === undefined) {
        throw new HttpError(400, `Unsupported mouse button: ${button}`);
    }

    return {
        name: normalized,
        button: BUTTON_MAP[normalized]
    };
}

function validateCoordinate(value, fieldName) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new HttpError(400, `${fieldName} must be a finite number.`);
    }
    if (value < -32768 || value > 32768) {
        throw new HttpError(400, `${fieldName} must be between -32768 and 32768.`);
    }
    return Math.round(value);
}

/* =========================================================
   KEYBOARD OPERATIONS
========================================================= */

async function typeText(text) {
    if (typeof text !== 'string' || text.length === 0) {
        throw new HttpError(400, 'text must be a non-empty string.');
    }

    if (text.length > 5000) {
        throw new HttpError(400, 'text must not exceed 5000 characters.');
    }

    await keyboard.type(text);

    return {
        success: true,
        action: 'type',
        length: text.length,
        message: 'Text typed successfully'
    };
}

async function pressKey(key, modifiers = []) {
    if (modifiers !== undefined && !Array.isArray(modifiers)) {
        throw new HttpError(400, 'modifiers must be an array of key names.');
    }

    const modifierList = modifiers || [];
    if (modifierList.length > 0) {
        return pressCombination([...modifierList, key]);
    }

    const mappedKey = getKey(key);

    await keyboard.pressKey(mappedKey);
    try {
        // Key pressed cleanly; release in finally so it never stays stuck.
    } finally {
        await keyboard.releaseKey(mappedKey);
    }

    return {
        success: true,
        action: 'press',
        key: String(key).trim(),
        message: `Key ${key} pressed successfully`
    };
}

async function keyDown(key) {
    const mappedKey = getKey(key);
    await keyboard.pressKey(mappedKey);

    return {
        success: true,
        action: 'keyDown',
        key: String(key).trim(),
        message: `Key ${key} pressed down`
    };
}

async function keyUp(key) {
    const mappedKey = getKey(key);
    await keyboard.releaseKey(mappedKey);

    return {
        success: true,
        action: 'keyUp',
        key: String(key).trim(),
        message: `Key ${key} released`
    };
}

async function pressCombination(keys) {
    if (!Array.isArray(keys) || keys.length === 0) {
        throw new HttpError(400, 'keys must be a non-empty array.');
    }

    if (keys.length > 6) {
        throw new HttpError(400, 'Key combination cannot exceed 6 keys.');
    }

    const normalized = keys.map(normalizeKeyName);
    const orderedNames = [
        ...normalized.filter(name => MODIFIER_NAMES.has(name)),
        ...normalized.filter(name => !MODIFIER_NAMES.has(name))
    ];

    const mappedKeys = orderedNames.map(getKey);
    const pressed = [];

    try {
        for (const mappedKey of mappedKeys) {
            await keyboard.pressKey(mappedKey);
            pressed.push(mappedKey);
        }
    } finally {
        for (const mappedKey of [...pressed].reverse()) {
            try {
                await keyboard.releaseKey(mappedKey);
            } catch (releaseError) {
                console.error('[INPUT] Failed to release key:', releaseError.message);
            }
        }
    }

    return {
        success: true,
        action: 'combination',
        keys: orderedNames,
        message: `Key combination ${orderedNames.join('+')} executed successfully`
    };
}

/* =========================================================
   MOUSE OPERATIONS
========================================================= */

async function moveMouse(options = {}) {
    const hasAbsolute = options.x !== undefined || options.y !== undefined;
    const hasRelative = options.dx !== undefined || options.dy !== undefined;

    if (!hasAbsolute && !hasRelative) {
        throw new HttpError(400, 'Either (x, y) or (dx, dy) coordinates are required.');
    }

    let targetX;
    let targetY;

    if (hasAbsolute) {
        targetX = validateCoordinate(Number(options.x), 'x');
        targetY = validateCoordinate(Number(options.y), 'y');
        if (options.x === undefined || options.y === undefined || typeof options.x !== 'number' || typeof options.y !== 'number') {
            throw new HttpError(400, 'Both numeric x and y coordinates are required.');
        }
    } else {
        if (typeof options.dx !== 'number' || typeof options.dy !== 'number') {
            throw new HttpError(400, 'Both numeric dx and dy offsets are required.');
        }
        const dx = validateCoordinate(options.dx, 'dx');
        const dy = validateCoordinate(options.dy, 'dy');
        const current = await mouse.getPosition();
        targetX = current.x + dx;
        targetY = current.y + dy;
    }

    await mouse.setPosition(new Point(targetX, targetY));

    return {
        success: true,
        action: 'move',
        x: targetX,
        y: targetY,
        message: 'Mouse moved successfully'
    };
}

async function moveIfCoordsProvided(options = {}) {
    if (options.x !== undefined || options.y !== undefined) {
        if (typeof options.x !== 'number' || typeof options.y !== 'number') {
            throw new HttpError(400, 'Both numeric x and y coordinates must be provided together.');
        }
        const targetX = validateCoordinate(options.x, 'x');
        const targetY = validateCoordinate(options.y, 'y');
        await mouse.setPosition(new Point(targetX, targetY));
    }
}

async function clickMouse(options = {}) {
    const buttonName = typeof options === 'string' ? options : (options.button ?? 'left');
    const mapped = getButton(buttonName);

    if (typeof options === 'object' && options !== null) {
        await moveIfCoordsProvided(options);
    }

    await mouse.click(mapped.button);

    return {
        success: true,
        action: 'click',
        button: mapped.name,
        message: `${mapped.name} mouse click executed successfully`
    };
}

async function doubleClickMouse(options = {}) {
    const buttonName = typeof options === 'string' ? options : (options.button ?? 'left');
    const mapped = getButton(buttonName);

    if (typeof options === 'object' && options !== null) {
        await moveIfCoordsProvided(options);
    }

    await mouse.doubleClick(mapped.button);

    return {
        success: true,
        action: 'doubleClick',
        button: mapped.name,
        message: `${mapped.name} mouse double-click executed successfully`
    };
}

async function mouseDown(button = 'left') {
    const mapped = getButton(button);
    await mouse.pressButton(mapped.button);

    return {
        success: true,
        action: 'mouseDown',
        button: mapped.name,
        message: `${mapped.name} mouse button pressed`
    };
}

async function mouseUp(button = 'left') {
    const mapped = getButton(button);
    await mouse.releaseButton(mapped.button);

    return {
        success: true,
        action: 'mouseUp',
        button: mapped.name,
        message: `${mapped.name} mouse button released`
    };
}

async function dragMouse(options = {}) {
    const mapped = getButton(options.button ?? 'left');

    const hasFrom = options.fromX !== undefined || options.fromY !== undefined;
    if (hasFrom) {
        if (typeof options.fromX !== 'number' || typeof options.fromY !== 'number') {
            throw new HttpError(400, 'Both numeric fromX and fromY must be provided.');
        }
        const fromX = validateCoordinate(options.fromX, 'fromX');
        const fromY = validateCoordinate(options.fromY, 'fromY');
        await mouse.setPosition(new Point(fromX, fromY));
    }

    const start = await mouse.getPosition();
    let endX;
    let endY;

    if (options.toX !== undefined || options.toY !== undefined) {
        if (typeof options.toX !== 'number' || typeof options.toY !== 'number') {
            throw new HttpError(400, 'Both numeric toX and toY must be provided.');
        }
        endX = validateCoordinate(options.toX, 'toX');
        endY = validateCoordinate(options.toY, 'toY');
    } else if (options.dx !== undefined || options.dy !== undefined) {
        if (typeof options.dx !== 'number' || typeof options.dy !== 'number') {
            throw new HttpError(400, 'Both numeric dx and dy must be provided.');
        }
        endX = start.x + validateCoordinate(options.dx, 'dx');
        endY = start.y + validateCoordinate(options.dy, 'dy');
    } else {
        throw new HttpError(400, 'Destination (toX, toY) or relative (dx, dy) is required.');
    }

    const startX = Math.round(start.x);
    const startY = Math.round(start.y);
    const steps = 10;
    const dragPath = [];
    for (let i = 1; i <= steps; i++) {
        dragPath.push(
            new Point(
                Math.round(startX + ((endX - startX) * i) / steps),
                Math.round(startY + ((endY - startY) * i) / steps)
            )
        );
    }

    await mouse.pressButton(mapped.button);
    try {
        await mouse.move(dragPath);
    } finally {
        await mouse.releaseButton(mapped.button);
    }

    return {
        success: true,
        action: 'drag',
        button: mapped.name,
        from: { x: start.x, y: start.y },
        to: { x: endX, y: endY },
        message: `Mouse dragged with ${mapped.name} button successfully`
    };
}

async function scrollMouse(options = {}) {
    if (typeof options === 'number') {
        options = { amount: options };
    }

    const hasDelta = options.deltaX !== undefined || options.deltaY !== undefined;

    if (hasDelta) {
        const dx = options.deltaX !== undefined ? validateCoordinate(options.deltaX, 'deltaX') : 0;
        const dy = options.deltaY !== undefined ? validateCoordinate(options.deltaY, 'deltaY') : 0;

        if (dx === 0 && dy === 0) {
            throw new HttpError(400, 'Non-zero deltaX or deltaY is required for scrolling.');
        }

        if (dy > 0) await mouse.scrollDown(dy);
        if (dy < 0) await mouse.scrollUp(Math.abs(dy));
        if (dx > 0) await mouse.scrollRight(dx);
        if (dx < 0) await mouse.scrollLeft(Math.abs(dx));

        return {
            success: true,
            action: 'scroll',
            deltaX: dx,
            deltaY: dy,
            message: 'Mouse scrolled successfully'
        };
    }

    if (typeof options.amount !== 'number' || !Number.isFinite(options.amount) || options.amount === 0) {
        throw new HttpError(400, 'Valid non-zero numeric scroll amount is required.');
    }

    const magnitude = Math.max(1, Math.round(Math.abs(options.amount)));
    if (magnitude > 1000) {
        throw new HttpError(400, 'Scroll amount must not exceed 1000.');
    }
    let direction = options.direction ? String(options.direction).trim().toLowerCase() : null;

    if (!direction) {
        direction = options.amount > 0 ? 'down' : 'up';
    }

    switch (direction) {
        case 'down':
            await mouse.scrollDown(magnitude);
            break;
        case 'up':
            await mouse.scrollUp(magnitude);
            break;
        case 'left':
            await mouse.scrollLeft(magnitude);
            break;
        case 'right':
            await mouse.scrollRight(magnitude);
            break;
        default:
            throw new HttpError(400, `Unsupported scroll direction: ${direction}`);
    }

    return {
        success: true,
        action: 'scroll',
        direction,
        amount: magnitude,
        message: `Mouse scrolled ${direction} successfully`
    };
}

module.exports = {
    KEY_MAP,
    BUTTON_MAP,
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
};
