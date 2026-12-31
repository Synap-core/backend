export {
  IntelligenceHubClient,
  AgentHubClient,
  intelligenceHubClient,
  IntelligenceAuthError,
  isRetryableHubError,
} from "./intelligence-hub-client.js";

export type {
  McpServerConfig,
  IntelligenceHubRequest,
  IntelligenceHubResponse,
  TurnPersonalityBody,
  AgentHubRequest,
  AgentHubResponse,
  HubResponse,
  ExtractedEntity,
  BranchDecision,
  TokenUsage,
  AIStep,
  CreatedProposal,
  ImportAnalysisPlan,
  ColumnMappingProposal,
  FollowUpChip,
  StructuredFollowUp,
  DynamicFormField,
  DynamicFormSpec,
  WorkspaceTiebreakResult,
  TranscriptionStatus,
  TranscribeOutcome,
  StructureFailure,
  ImportLabelRequest,
  ImportUnitLabel,
  ImportLabelAnswer,
  ImportLabelOutcome,
} from "./intelligence-hub-client.js";

export {
  resolveIntelligenceService,
  resolveAgent,
  getDefaultActiveService,
  setDefaultIntelligenceService,
  selectPodDefaultService,
  selectIntelligenceService,
  envIntelligenceEndpoint,
  describeServingIntelligence,
  isIntelligenceServiceOrigin,
  _resetIntelligenceServiceOriginsForTest,
} from "./intelligence-routing.js";

export type {
  ServiceResolutionContext,
  ResolvedService,
  IntelligenceServiceRow,
  IntelligenceSelection,
  IntelligenceSelectionVia,
  ServingIntelligence,
} from "./intelligence-routing.js";

export {
  iterateISChatStream,
  drainISChatStream,
  narrowPartialFailure,
} from "./is-chat-stream.js";

export type {
  ISChatStreamFrame,
  DrainISChatStreamOptions,
  DrainISChatStreamResult,
  ISPartialFailure,
} from "./is-chat-stream.js";

export {
  requestHeadlessChatText,
  requestTaskExecute,
} from "./is-headless-transport.js";

export type {
  HeadlessChatRequest,
  HeadlessTaskExecuteRequest,
  RunToolProfile,
} from "./is-headless-transport.js";

// IS call budgets + attributed failures — the SSOT every backend→IS fetch uses
// for its timeout and its failure message (see is-call-budget.ts for the
// 2026-07-31 incident that motivated it).
export {
  isCallBudgetMs,
  describeISFailure,
  describeISHttpError,
  describeISEmptyGeneration,
  isRetryableError,
} from "./is-call-budget.js";

export type { ISCallKind, ISCallContext } from "./is-call-budget.js";

// AI usage/finish-reason capture — the side channel that carries an IS
// generation's `usage` + `finishReason` to the automation step ledger WITHOUT
// touching the `ai.generate` output contract (see ai-usage-collector.ts).
export {
  AiUsageCollector,
  beginAiUsageCapture,
  withAiUsageCapture,
  recordAiUsage,
  currentAiUsage,
} from "./ai-usage-collector.js";

export type {
  AiUsageSample,
  AiUsageTotals,
  AiUsageDetail,
} from "./ai-usage-collector.js";

export {
  judgeSessionCriteria,
  isJudgeRequestRefused,
} from "./session-judge-client.js";
export type {
  JudgeCriteriaRequest,
  JudgeCriteriaResult,
} from "./session-judge-client.js";

export {
  postSessionIntelligence,
  requestSessionTitle,
} from "./session-intelligence-client.js";
export type {
  SessionTitleRequest,
  SessionTitleResult,
} from "./session-intelligence-client.js";

export { requestRevisedLessons } from "./session-lessons-client.js";
export type {
  ReviseLessonsRequest,
  ReviseLessonsResult,
  StageLessonFinding,
} from "./session-lessons-client.js";
