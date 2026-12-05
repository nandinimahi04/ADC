'use strict';

/*
 * Strict validation of AI action plans.
 *
 * Accepted shape (nothing else):
 *   {
 *     "steps":  [ { "tool": "<allowlisted name>", "args": { ... } } ],   // 0..MAX_STEPS
 *     "reply":  "short message for the user"                            // optional
 *   }
 *
 * Unknown top-level keys, unknown tools, unknown or missing arguments,
 * wrong types, out-of-range numbers, control characters, '..' path
 * segments, prototype keys and oversized input are all rejected. The
 * validator returns a fresh object; the model's object is never reused.
 */

const { TOOLS, maxRisk } = require('./tools');

const MAX_STEPS = 5;
const MAX_REPLY = 300;
const MAX_RAW_CHARS = 8000;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

class PlanValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'PlanValidationError';
    }
}

function fail(message) {
    throw new PlanValidationError(message);
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.getPrototypeOf(value) === Object.prototype;
}

function checkKeys(obj, allowed, where) {
    for (const key of Object.keys(obj)) {
        if (FORBIDDEN_KEYS.has(key)) fail(`${where}: forbidden key "${key}"`);
        if (!allowed.includes(key)) fail(`${where}: unexpected key "${key}"`);
    }
}

function validateString(value, spec, where) {
    if (typeof value !== 'string') fail(`${where}: must be a string`);
    if (value.length < spec.min || value.length > spec.max) fail(`${where}: length must be ${spec.min}..${spec.max}`);
    const controlTest = spec.allowNewlines ? CONTROL_CHARS : /[\u0000-\u001f\u007f]/;
    if (controlTest.test(value)) fail(`${where}: control characters are not allowed`);
    if (spec.pattern && !spec.pattern.test(value)) fail(`${where}: invalid format`);
    if (spec.noDotDot && value.split(/[\\/]/).some(part => part === '..')) fail(`${where}: ".." is not allowed`);
    return value;
}

function validateValue(value, spec, where) {
    switch (spec.type) {
        case 'string':
            return validateString(value, spec, where);
        case 'integer':
            if (!Number.isSafeInteger(value)) fail(`${where}: must be an integer`);
            if (value < spec.min || value > spec.max) fail(`${where}: must be ${spec.min}..${spec.max}`);
            return value;
        case 'boolean':
            if (typeof value !== 'boolean') fail(`${where}: must be true or false`);
            return value;
        case 'enum': {
            if (typeof value !== 'string') fail(`${where}: must be a string`);
            const normalized = value.trim().toLowerCase();
            if (!spec.values.includes(normalized)) fail(`${where}: "${value}" is not allowed`);
            return normalized;
        }
        case 'keys': {
            if (!Array.isArray(value)) fail(`${where}: must be an array`);
            if (value.length < spec.min || value.length > spec.max) fail(`${where}: must have ${spec.min}..${spec.max} keys`);
            return value.map((key, i) => validateValue(key, { type: 'enum', values: spec.values }, `${where}[${i}]`));
        }
        default:
            return fail(`${where}: unsupported type`);
    }
}

function validateStep(step, index) {
    const where = `steps[${index}]`;
    if (!isPlainObject(step)) fail(`${where}: must be an object`);
    checkKeys(step, ['tool', 'args'], where);

    if (typeof step.tool !== 'string' || !Object.prototype.hasOwnProperty.call(TOOLS, step.tool)) {
        fail(`${where}: tool "${String(step.tool).slice(0, 40)}" is not allowed`);
    }
    const tool = TOOLS[step.tool];

    const rawArgs = step.args === undefined ? {} : step.args;
    if (!isPlainObject(rawArgs)) fail(`${where}.args: must be an object`);
    checkKeys(rawArgs, Object.keys(tool.args), `${where}.args`);

    const args = {};
    for (const [field, spec] of Object.entries(tool.args)) {
        const present = Object.prototype.hasOwnProperty.call(rawArgs, field) && rawArgs[field] !== null;
        if (!present) {
            if (tool.required.includes(field)) fail(`${where}.args.${field}: is required`);
            continue;
        }
        args[field] = validateValue(rawArgs[field], spec, `${where}.args.${field}`);
    }

    if (tool.oneOf && !tool.oneOf.some(group => group.every(field => field in args))) {
        fail(`${where}.args: needs one of ${tool.oneOf.map(g => g.join('+')).join(' or ')}`);
    }

    return { tool: step.tool, args, risk: tool.risk };
}

/**
 * Validates a plan object. Returns { steps, reply, risk, requiresConfirmation }.
 * Throws PlanValidationError on any violation.
 */
function validatePlan(plan) {
    if (!isPlainObject(plan)) fail('plan: must be a JSON object');
    checkKeys(plan, ['steps', 'reply'], 'plan');

    if (!Array.isArray(plan.steps)) fail('plan.steps: must be an array');
    if (plan.steps.length > MAX_STEPS) fail(`plan.steps: at most ${MAX_STEPS} steps`);

    const steps = plan.steps.map(validateStep);

    let reply = '';
    if (plan.reply !== undefined && plan.reply !== null) {
        reply = validateString(plan.reply, { min: 0, max: MAX_REPLY, allowNewlines: true }, 'plan.reply');
    }

    if (steps.length === 0 && !reply) fail('plan: empty');

    const risk = steps.length ? maxRisk(steps.map(s => s.risk)) : 'LOW';
    return {
        steps,
        reply,
        risk,
        // Any step that changes something needs the user's explicit OK first.
        requiresConfirmation: steps.some(s => s.risk !== 'LOW')
    };
}

/** Parses model output text as JSON (no repair, no eval) and validates it. */
function parseAndValidatePlan(rawText) {
    if (typeof rawText !== 'string' || rawText.length === 0) fail('model returned no output');
    if (rawText.length > MAX_RAW_CHARS) fail('model output is too large');
    let parsed;
    try {
        parsed = JSON.parse(rawText);
    } catch {
        fail('model output is not valid JSON');
    }
    return validatePlan(parsed);
}

/** JSON Schema given to Ollama's structured-output `format` (shape hint only; the validator above is authoritative). */
const OLLAMA_FORMAT_SCHEMA = Object.freeze({
    type: 'object',
    additionalProperties: false,
    required: ['steps'],
    properties: {
        steps: {
            type: 'array',
            maxItems: MAX_STEPS,
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['tool', 'args'],
                properties: {
                    tool: { type: 'string', enum: Object.keys(TOOLS) },
                    args: { type: 'object' }
                }
            }
        },
        reply: { type: 'string', maxLength: MAX_REPLY }
    }
});

module.exports = {
    MAX_STEPS,
    PlanValidationError,
    validatePlan,
    parseAndValidatePlan,
    OLLAMA_FORMAT_SCHEMA
};
