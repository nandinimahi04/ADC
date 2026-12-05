'use strict';

/*
 * Verified model catalogue.
 *
 * The agent only uses models listed here: each entry records a licence that
 * was checked and found compatible with free public and commercial use,
 * plus the hardware it needs. Adding a model means verifying its licence
 * first (see PROJECT_PLAN.md §6) and recording where it was verified.
 *
 * Policy (PROJECT_PLAN.md §6.1): only Apache-2.0 / MIT models may be the
 * default. Custom-licence models (e.g. Llama) need a written review, are
 * marked defaultEligible:false, and are used only if the owner selects them
 * explicitly with ADC_AI_MODEL.
 *
 * Nothing in this file downloads anything.
 */

const MODELS = Object.freeze([
    Object.freeze({
        id: 'llama3.2:3b',
        aliases: ['llama3.2', 'llama3.2:latest'],
        family: 'Llama 3.2 (Meta), 3B instruct, text-only, Q4_K_M',
        // An alias tag (e.g. "latest") is accepted only if Ollama reports
        // exactly this family and parameter size for it.
        expect: Object.freeze({ family: 'llama', parameterSize: '3.2B' }),
        license: 'Llama 3.2 Community License Agreement',
        licenseType: 'custom',
        // Written review: PROJECT_PLAN.md §6.5. Allowed for commercial use
        // with conditions, but not an OSI licence, so never the default.
        defaultEligible: false,
        licenseVerified: '2026-12-05, from the licence text bundled in the Ollama model (layers sha256:fcc5a6be…, sha256:a70ff7e5…)',
        commercialUse: true,
        licenseConditions: [
            'Display "Built with Llama" when distributing a product that includes Llama materials, and include a copy of the licence.',
            'Comply with the Llama 3.2 Acceptable Use Policy.',
            'Products with more than 700 million monthly active users need a separate licence from Meta.',
            'The EU restriction in the policy applies to the multimodal (vision) models only, not to this text model.'
        ],
        attribution: 'Built with Llama',
        downloadSizeGB: 2.0,
        minRamGB: 8,
        recommendedVramGB: 3,
        tiers: ['mid', 'high'],
        osiOpenSource: false
    })
]);

/** Candidates still to be evaluated (licence looks compatible; not downloaded). */
const CANDIDATES = Object.freeze([
    { id: 'qwen3 (≤4B)', license: 'Apache-2.0', status: 'to evaluate — needs download approval' },
    { id: 'granite (IBM, small)', license: 'Apache-2.0', status: 'to evaluate — needs download approval' },
    { id: 'phi-4-mini', license: 'MIT', status: 'to evaluate — needs download approval' }
]);

/** Models known to be unsuitable for a public product. */
const REJECTED = Object.freeze([
    { id: 'qwen2.5:3b', reason: 'Qwen Research License — non-commercial only' }
]);

function findModel(modelId) {
    if (typeof modelId !== 'string') {
        return null;
    }
    const wanted = modelId.trim().toLowerCase();
    return MODELS.find(m => m.id === wanted || m.aliases.includes(wanted)) || null;
}

/** Default-eligible (Apache-2.0 / MIT) model for a tier, or null. */
function recommendModelForTier(tier) {
    return MODELS.find(m => m.defaultEligible && m.tiers.includes(tier)) || null;
}

module.exports = {
    MODELS,
    CANDIDATES,
    REJECTED,
    findModel,
    recommendModelForTier
};
