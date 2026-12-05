'use strict';

/*
 * AI planning service: picks the configured provider, enforces the verified
 * model catalogue, and returns validated plans. It never executes anything.
 *
 * Configuration (environment):
 *   ADC_AI_PROVIDER     none (default) | ollama
 *   ADC_AI_MODEL        no default — must be a model in models.catalog.js
 *                       (custom-licence models are opt-in only, see §6.1)
 *   ADC_AI_OLLAMA_URL   default http://127.0.0.1:11434 — loopback only
 *   ADC_AI_TIMEOUT_MS   default 30000
 */

const { NoneProvider } = require('./providers/none.provider');
const { OllamaProvider } = require('./providers/ollama.provider');
const { findModel, recommendModelForTier } = require('./models.catalog');
const { parseAndValidatePlan, PlanValidationError } = require('./plan.schema');
const { getHardwareProfile } = require('./hardware');

const MAX_INPUT_CHARS = 500;

let provider = null;
let providerConfigError = '';
let inFlight = false;

function aiError(code, message, status) {
    const error = new Error(message);
    error.code = code;
    error.statusCode = status;
    return error;
}

function readConfig() {
    const providerName = String(process.env.ADC_AI_PROVIDER || 'none').trim().toLowerCase();
    const modelId = String(process.env.ADC_AI_MODEL || '').trim();
    const timeoutMs = Math.min(Math.max(Number(process.env.ADC_AI_TIMEOUT_MS) || 30000, 2000), 120000);
    return { providerName, modelId, timeoutMs, ollamaUrl: process.env.ADC_AI_OLLAMA_URL };
}

function configureAi(overrides = {}) {
    const config = { ...readConfig(), ...overrides };
    providerConfigError = '';

    if (config.providerName === 'none') {
        provider = new NoneProvider();
        return provider;
    }
    if (config.providerName !== 'ollama') {
        providerConfigError = `Unknown ADC_AI_PROVIDER "${config.providerName}".`;
        provider = new NoneProvider(providerConfigError);
        return provider;
    }

    if (!config.modelId) {
        providerConfigError = 'No AI model selected. Set ADC_AI_MODEL to a model from the verified list (models.catalog.js).';
        provider = new NoneProvider(providerConfigError);
        return provider;
    }

    const model = findModel(config.modelId);
    if (!model) {
        providerConfigError = `Model "${config.modelId}" is not in the verified model list (licence not verified). See models.catalog.js.`;
        provider = new NoneProvider(providerConfigError);
        return provider;
    }

    try {
        provider = new OllamaProvider({
            baseUrl: config.ollamaUrl,
            catalogEntry: model,
            timeoutMs: config.timeoutMs,
            fetchImpl: config.fetchImpl
        });
    } catch (error) {
        providerConfigError = error.message;
        provider = new NoneProvider(providerConfigError);
    }
    return provider;
}

function getProvider() {
    return provider || configureAi();
}

async function getAiStatus() {
    const current = getProvider();
    const [state, hardware] = await Promise.all([current.status(), getHardwareProfile()]);
    const model = current.catalogEntry || null;
    const recommended = recommendModelForTier(hardware.tier);

    return {
        provider: current.name,
        available: state.available,
        reason: state.reason || '',
        model: model ? {
            id: model.id,
            license: model.license,
            licenseType: model.licenseType || 'osi',
            defaultEligible: Boolean(model.defaultEligible),
            commercialUse: model.commercialUse,
            attribution: model.attribution,
            licenseConditions: model.licenseConditions
        } : null,
        hardware: {
            tier: hardware.tier,
            ramGB: hardware.ramGB,
            cpuThreads: hardware.cpuThreads,
            gpus: hardware.gpus,
            vramGB: hardware.vramGB
        },
        recommendedModel: recommended ? recommended.id : null,
        fallback: 'rules'
    };
}

function sanitizeUserText(text) {
    if (typeof text !== 'string') {
        throw aiError('AI_BAD_INPUT', 'text is required.', 400);
    }
    const cleaned = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (!cleaned) {
        throw aiError('AI_BAD_INPUT', 'text is required.', 400);
    }
    if (cleaned.length > MAX_INPUT_CHARS) {
        throw aiError('AI_BAD_INPUT', `text must be at most ${MAX_INPUT_CHARS} characters.`, 400);
    }
    return cleaned;
}

/**
 * Turns a user request into a validated plan.
 * Throws with code AI_UNAVAILABLE / AI_MODEL_MISSING / AI_TIMEOUT (503),
 * AI_INVALID_PLAN (422), AI_BUSY (429) or AI_BAD_INPUT (400).
 */
async function createPlan(text) {
    const userText = sanitizeUserText(text);
    const current = getProvider();

    if (current.name === 'none') {
        throw aiError('AI_UNAVAILABLE', current.reason, 503);
    }
    if (inFlight) {
        throw aiError('AI_BUSY', 'The local AI is busy with another request. Try again in a moment.', 429);
    }

    inFlight = true;
    const started = Date.now();
    try {
        let raw;
        try {
            raw = await current.generatePlan(userText);
        } catch (error) {
            throw aiError(error.code || 'AI_UNAVAILABLE', error.message, 503);
        }

        let plan;
        try {
            plan = parseAndValidatePlan(raw);
        } catch (error) {
            if (error instanceof PlanValidationError) {
                throw aiError('AI_INVALID_PLAN', `The AI proposed an invalid plan and it was discarded (${error.message}).`, 422);
            }
            throw error;
        }

        return {
            source: 'ai',
            provider: current.name,
            model: current.model,
            attribution: current.catalogEntry?.attribution || '',
            latencyMs: Date.now() - started,
            ...plan
        };
    } finally {
        inFlight = false;
    }
}

function resetAi() {
    provider = null;
    providerConfigError = '';
    inFlight = false;
}

module.exports = {
    MAX_INPUT_CHARS,
    configureAi,
    getAiStatus,
    createPlan,
    resetAi
};
