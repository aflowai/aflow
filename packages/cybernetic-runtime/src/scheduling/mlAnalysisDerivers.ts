import { registerRunDeriver } from '@aflow/schemas';
import { vetApiCalls } from '@aflow/platform-artifacts';

/**
 * The ML Analysis skill's API-lane allowlist: every sample and extract call an
 * agent proposes passes it before the call is made. The ref is spelled here,
 * not read from the skill at load, because suites that mock
 * `@aflow/platform-artifacts` still load this module.
 */
export const ML_ANALYSIS_VET_API_CALLS_DERIVER = 'ml-analysis.vet-api-calls' as const;

registerRunDeriver(ML_ANALYSIS_VET_API_CALLS_DERIVER, (args) => vetApiCalls(args));
