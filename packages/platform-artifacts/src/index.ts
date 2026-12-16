// Types
export type {
  PlatformAgentEntry,
  PlatformSkillBundleEntry,
  PlatformSkillManifest,
  PlatformWorkflowDef,
} from './types.js';

// Registry lookups
export {
  getPlatformAgent,
  getPlatformAgentBySystemRole,
  listPlatformAgents,
  getPlatformSkillBundle,
  listPlatformSkillBundles,
  getPlatformWorkflow,
  listPlatformWorkflows,
  getPlatformEvalSuite,
} from './registry.js';

// Reserved key checks (for write guards and UI badges)
export {
  isPlatformAgentId,
  isPlatformSystemRole,
  isPlatformSkillId,
  isPlatformWorkflowSlug,
  isPlatformArtifactId,
  PLATFORM_AGENT_IDS,
  PLATFORM_SYSTEM_ROLES,
  PLATFORM_SKILL_IDS,
  PLATFORM_WORKFLOW_SLUGS,
} from './reservedKeys.js';

// Re-export CapabilityFlowDefinition type for consumers that need it
export type { CapabilityFlowDefinition } from './capabilityAgents.js';

// Direct access to definition arrays (for seed migration / cleanup scripts)
export { CAPABILITY_FLOWS, ML_PREDICTION_AGENT } from './capabilityAgents.js';
export {
  CYBERNETIC_AGENTS,
  CYBERNETIC_SYSTEM_ROLES,
  HELMSMAN_PINNED_FLOOR,
  HELMSMAN_DISCOVERY_PRESET,
  RUNNER_PROMPT_TEMPLATE,
  SHARED_EVIDENCE_DIRECTIVE,
} from './cyberneticAgents.js';
export { composeHelmsmanSurface } from './helmsmanSurface.js';
export type { HelmsmanSurface } from './helmsmanSurface.js';
export { PLATFORM_SKILL_BUNDLES, ALL_PLATFORM_WORKFLOWS } from './skillBundles.js';

export { SKILL_CATALOG, getSkillCatalogEntry, listSkillCatalog } from './skillCatalog.js';
// The Daily Trading Cycle's approved-set rule and desk tally, registered by the runtime
export {
  approvedThesesIssues,
  deskTallyDerivation,
  DESK_TALLY_DERIVER,
  type ApprovedSetRead,
  type ApprovedSetWriter,
  type ApprovedSetWriterRun,
} from './skillCatalog/dailyTradingCycleApproved.js';
// The Strategy Desk's severity gate, registered as a validator by the runtime
export { deskApprovalIssues } from './skillCatalog/strategyDeskReview.js';
export { DESK_APPROVAL_VALIDATOR_REF } from './skillCatalog/strategyDeskRules.js';
// The ML Analysis skill's API-lane allowlist, registered as a run deriver by the runtime
export { ML_ANALYSIS_VET_DERIVER, vetApiCalls } from './skillCatalog/mlAnalysisVet.js';
// The Daily Trading Cycle's market regime, registered as a run deriver by the runtime
export { gatherMarketRegime } from './skillCatalog/dailyTradingCycleRegime.js';
// The Daily Trading Cycle's and the Trading Reflection's calendar windows and trading days, registered as run derivers by the runtime
export {
  cycleCalendarWindow,
  cycleTradingDay,
  reflectionCalendarWindow,
  reflectionTradingDay,
} from './skillCatalog/exchangeClock.js';
export { approvedThesesPath, slotKeyOf } from './skillCatalog/dailyTradingCycleApproved.js';
// The close report's day-resolution rules, registered as validatorRefs by the runtime
export {
  closeReasonIssues,
  dayResolutionIssues,
  type CycleLedgerDoc,
  type DayResolutionIssue,
} from './skillCatalog/dailyTradingCycleDayResolutions.js';
// The Performance Review's period reader, registered as a campaign reader by the runtime
export { REVIEW_PERIOD_READER } from './skillCatalog/performanceReview.js';
// The questions Publish Local Changes is measured on, for the measurement that sets their bars
export {
  AFTER_CHECK_QUESTION,
  AFTER_CHECK_QUESTION_NAME,
  AFTER_CHECK_ROUTES,
  AFTER_REVIEW_QUESTION,
  AFTER_REVIEW_QUESTION_NAME,
  AFTER_REVIEW_ROUTES,
} from './skillCatalog/publishLocalChangesDecisions.js';

export {
  CONNECTOR_CATALOG,
  getConnectorCatalogEntry,
  getConnectorDefinitionByApiId,
  listConnectorCatalog,
} from './connectorCatalog/index.js';

export {
  SKILL_BUNDLE_CATALOG,
  CODING_LOOP_PART_IDS,
  getSkillBundleEntry,
  listSkillBundles,
  findUnresolvedSkillCatalogIds,
} from './skillBundleCatalog.js';

export { SPACE_TEMPLATE_CATALOG, getSpaceTemplate } from './spaceTemplateCatalog.js';
export type { SpaceTemplateListing } from './spaceTemplateCatalog.js';
export {
  findSpaceTemplateLocalReferences,
  findSpaceTemplateUnresolvedReferences,
} from './spaceTemplateGuard.js';

export {
  STORE_CATALOG,
  listCatalog,
  getCatalogEntry,
  curatedIntegrationIcon,
  computeStoreCatalogHashes,
} from './storeCatalog/index.js';
export type { ListCatalogFilter, StoreCatalogHashes } from './storeCatalog/index.js';
export { catalogEntryContentHash } from './storeCatalog/contentHash.js';
export { issuerHosts, templateHostPattern } from './storeCatalog/hostManifest.js';
export {
  isListingComposed,
  listingRequiredOperations,
  uncomposedListingReason,
} from './storeCatalog/composedLanes.js';
export { searchCatalog, searchListings } from './storeCatalog/search.js';
export type { StoreSearchOptions, StoreSearchResult } from './storeCatalog/search.js';

export {
  WORK_BOARD_DEFINITION,
  WORK_BOARD_CATALOG_PIN,
  WORK_BOARD_VIEW_SOURCE,
} from './appletFixtures/workBoard.js';
export { CHESS_DEFINITION, CHESS_CATALOG_PIN, CHESS_VIEW_SOURCE } from './appletFixtures/chess.js';
export { FILM_DEFINITION, FILM_CATALOG_PIN, FILM_VIEW_SOURCE } from './appletFixtures/film.js';

export { APPLET_CATALOG } from './appletCatalog/index.js';
export type { AppletCatalogListing } from './appletCatalog/index.js';

export {
  StrategyArchetypeSchema,
  StrategyArchetypePresetSchema,
  STRATEGY_ARCHETYPES,
  getStrategyArchetype,
  listStrategyArchetypes,
  getArchetypePreset,
} from './strategyArchetypes.js';
export type { StrategyArchetype, StrategyArchetypePreset } from './strategyArchetypes.js';
export {
  resolveHelmsmanBaseSurface,
  resolveHelmsmanCapabilities,
  estimateOperationTokens,
  withCountedPins,
  HELMSMAN_COUNTED_PIN_MIN_CALLS,
} from './helmsmanCapabilities.js';

export {
  allHelpArticles,
  getHelpArticle,
  listHelpArticles,
  searchHelpArticles,
  toHelpArticleSummary,
} from './helpCenter/index.js';
export type { HelpArticleFilter, HelpSearchOptions, HelpSearchResult } from './helpCenter/index.js';

// The go-live rehearsal of Store bundles (Plan 346)
export * from './rehearsal/index.js';
