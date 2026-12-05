'use strict';

/*
 * Tool allowlist for AI action plans.
 *
 * The model may only *propose* steps that use these tools. Every step is
 * validated against the argument schema below; anything else is rejected.
 * The agent never executes a plan: the phone runs validated steps through
 * the same typed, authenticated API (and confirmation challenges) used by
 * the rule-based parser. There is no tool for shell commands, scripts,
 * code, URLs, downloads, registry, services, processes or settings.
 *
 * Tool names and argument shapes match the mobile app's Intent types
 * (chat-rules.ts), so the phone maps a step to an Intent 1:1.
 *
 * Risk uses the agent's existing scale (confirmation.service.js). For AI
 * plans, keyboard/mouse input is raised to MEDIUM because the text comes
 * from a model rather than from the user's own words.
 */

const APPS = ['chrome', 'edge', 'firefox', 'notepad', 'vscode', 'calculator'];
const POWER = ['shutdown', 'restart', 'lock', 'sleep'];
const MOUSE_BUTTONS = ['left', 'right', 'middle'];
const SCROLL_DIRECTIONS = ['up', 'down', 'left', 'right'];

const MODIFIERS = ['ctrl', 'control', 'alt', 'shift', 'win', 'windows', 'meta', 'cmd'];
const NAMED_KEYS = [
    'enter', 'return', 'escape', 'esc', 'tab', 'space', 'backspace', 'delete', 'insert',
    'home', 'end', 'pageup', 'pagedown', 'up', 'down', 'left', 'right',
    'capslock', 'printscreen', 'volumeup', 'volumedown', 'mute',
    'playpause', 'nexttrack', 'previoustrack'
];
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'.split('');
const DIGITS = '0123456789'.split('');
const FUNCTION_KEYS = Array.from({ length: 12 }, (_, i) => `f${i + 1}`);
const KEYS = [...NAMED_KEYS, ...LETTERS, ...DIGITS, ...FUNCTION_KEYS];
const COMBO_KEYS = [...MODIFIERS, ...KEYS];

const BROWSER_ACTIONS = ['new_tab', 'close_tab', 'next_tab', 'previous_tab', 'go_to_tab', 'last_tab', 'refresh', 'back', 'forward'];

const RISK_ORDER = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

// Argument field types ------------------------------------------------------

const str = (max, extra = {}) => ({ type: 'string', min: 1, max, ...extra });
const int = (min, max) => ({ type: 'integer', min, max });
const bool = () => ({ type: 'boolean' });
const enumOf = values => ({ type: 'enum', values });
const keyArray = () => ({ type: 'keys', min: 2, max: 4, values: COMBO_KEYS });

const WINDOWS_PATH = { pattern: /^[A-Za-z]:\\[^\0-\x1f<>"|?*]*$/, noDotDot: true };
const FILE_NAME = { pattern: /^[^\0-\x1f\\/:*?"<>|]+$/, noDotDot: true };

/**
 * name -> { risk, description, args: { field: spec }, required: [...],
 *           oneOf?: [[fields...], ...] (at least one group fully present) }
 */
const TOOLS = Object.freeze({
    open_app: { risk: 'MEDIUM', description: 'Open an allowed application', args: { app: enumOf(APPS) }, required: ['app'] },
    close_app: { risk: 'HIGH', description: 'Close an allowed application (unsaved work may be lost)', args: { app: enumOf(APPS) }, required: ['app'] },
    power: { risk: 'CRITICAL', description: 'Lock, sleep, restart or shut down the PC', args: { command: enumOf(POWER) }, required: ['command'] },
    cleanup_temp: { risk: 'HIGH', description: 'Delete temporary files', args: {}, required: [] },

    battery: { risk: 'LOW', description: 'Read battery level', args: {}, required: [] },
    cpu: { risk: 'LOW', description: 'Read CPU usage', args: {}, required: [] },
    temperature: { risk: 'LOW', description: 'Read CPU temperature', args: {}, required: [] },
    memory: { risk: 'LOW', description: 'Read memory usage', args: {}, required: [] },
    system_info: { risk: 'LOW', description: 'Read system information', args: {}, required: [] },
    connection: { risk: 'LOW', description: 'Check the connection to the PC', args: {}, required: [] },
    device_info: { risk: 'LOW', description: 'Show which PC this phone is connected to', args: {}, required: [] },

    type_text: { risk: 'MEDIUM', description: 'Type text at the cursor', args: { text: str(500, { allowNewlines: true }) }, required: ['text'] },
    press_key: { risk: 'MEDIUM', description: 'Press one key', args: { key: enumOf(KEYS) }, required: ['key'] },
    browser: {
        risk: 'MEDIUM',
        description: 'Browser shortcut in the window in front; go_to_tab needs tab 1-8',
        args: { action: enumOf(BROWSER_ACTIONS), tab: int(1, 8) },
        required: ['action']
    },
    key_combo: { risk: 'MEDIUM', description: 'Press a key combination, e.g. ["ctrl","c"]', args: { keys: keyArray() }, required: ['keys'] },

    mouse_move: {
        risk: 'MEDIUM',
        description: 'Move the mouse to x,y or by dx,dy pixels',
        args: { x: int(0, 10000), y: int(0, 10000), dx: int(-5000, 5000), dy: int(-5000, 5000) },
        required: [],
        oneOf: [['x', 'y'], ['dx'], ['dy']]
    },
    mouse_click: { risk: 'MEDIUM', description: 'Click a mouse button', args: { button: enumOf(MOUSE_BUTTONS), double: bool() }, required: ['button'] },
    mouse_scroll: { risk: 'MEDIUM', description: 'Scroll', args: { direction: enumOf(SCROLL_DIRECTIONS), amount: int(1, 50) }, required: ['direction', 'amount'] },

    list_apps: { risk: 'LOW', description: 'List applications that have an open window', args: {}, required: [] },
    switch_app: { risk: 'MEDIUM', description: 'Bring an open application to the front', args: { app: enumOf(APPS) }, required: ['app'] },
    list_drives: { risk: 'LOW', description: 'List drives', args: {}, required: [] },
    search_files: {
        risk: 'LOW',
        description: 'Find files or folders by name (allowed folders only; path optional)',
        args: { query: str(100, FILE_NAME), path: str(260, WINDOWS_PATH) },
        required: ['query']
    },
    allowed_roots: { risk: 'LOW', description: 'Show the folders the phone may access', args: {}, required: [] },
    list_dir: { risk: 'LOW', description: 'List a folder (allowed folders only)', args: { path: str(260, WINDOWS_PATH) }, required: ['path'] },
    open_file: { risk: 'MEDIUM', description: 'Open a file with its default app', args: { path: str(260, WINDOWS_PATH) }, required: ['path'] },
    create_folder: { risk: 'MEDIUM', description: 'Create a folder', args: { path: str(260, WINDOWS_PATH), name: str(255, FILE_NAME) }, required: ['path', 'name'] },
    rename_item: { risk: 'MEDIUM', description: 'Rename a file or folder', args: { path: str(260, WINDOWS_PATH), newName: str(255, FILE_NAME) }, required: ['path', 'newName'] },
    delete_item: { risk: 'CRITICAL', description: 'Delete a file or folder', args: { path: str(260, WINDOWS_PATH) }, required: ['path'] },

    show_logs: { risk: 'LOW', description: 'Show recent command history', args: { limit: int(1, 100) }, required: [] }
});

function maxRisk(risks) {
    let index = 0;
    for (const risk of risks) {
        index = Math.max(index, RISK_ORDER.indexOf(risk));
    }
    return RISK_ORDER[index];
}

/** Compact tool list for the model prompt. */
function describeToolsForPrompt() {
    return Object.entries(TOOLS).map(([name, tool]) => {
        const args = Object.entries(tool.args).map(([field, spec]) => {
            let type = spec.type;
            if (spec.type === 'enum') type = spec.values.join('|');
            if (spec.type === 'keys') type = 'array of 2-4 key names';
            if (spec.type === 'integer') type = `integer ${spec.min}..${spec.max}`;
            if (spec.type === 'string') type = `string (max ${spec.max})`;
            const optional = tool.required.includes(field) ? '' : '?';
            return `${field}${optional}: ${type}`;
        });
        return `- ${name}(${args.join(', ')}): ${tool.description}`;
    }).join('\n');
}

module.exports = {
    TOOLS,
    RISK_ORDER,
    APPS,
    KEYS,
    COMBO_KEYS,
    maxRisk,
    describeToolsForPrompt
};
