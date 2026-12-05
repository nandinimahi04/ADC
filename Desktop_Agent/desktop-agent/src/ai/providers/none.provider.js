'use strict';

/** AI disabled: the phone keeps using its rule-based parser. */
class NoneProvider {
    constructor(reason = 'AI planning is turned off (ADC_AI_PROVIDER=none).') {
        this.name = 'none';
        this.reason = reason;
    }

    async status() {
        return { available: false, reason: this.reason };
    }

    async generatePlan() {
        const error = new Error(this.reason);
        error.code = 'AI_UNAVAILABLE';
        throw error;
    }
}

module.exports = { NoneProvider };
