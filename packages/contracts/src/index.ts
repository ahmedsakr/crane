/** Shared domain/HTTP shapes and pure presentation helpers. No runtime dependencies. */
export { errorMessage } from "./errors.js";
export { runCostLabel, runTokens } from "./run-labels.js";
export { checkLogPreview, failureExcerpt, tapFailures } from "./check-logs.js";
export { failedReviewChecks } from "./send-back.js";
export type { SendBack, SendBackCheck } from "./send-back.js";
export { GOAL_TASK_PHASES, goalProgress, goalTaskPhase, validateGoalPlan, goalWaves } from "./goals.js";
export type { Goal, GoalTask, GoalTaskPhase, GoalPlan, GoalProgress, GoalDetail, GoalListItem, GoalSummary, NewGoal } from "./goals.js";
export {
  AFTER_MERGE_LABEL,
  AFTER_MERGE_EDITORS_LABEL,
  AFTER_MERGE_RESEARCH_HEADING,
  AFTER_MERGE_PROPOSAL_STATUS_LABEL,
  AFTER_MERGE_RUN_STATUS_LABEL,
  AFTER_MERGE_STEP_STATUS_LABEL,
  AFTER_MERGE_CHANGE_ACTION_LABEL,
  validateAfterMergePlan,
  validateAfterMergeSteps,
} from "./after-merge.js";
export type {
  AfterMergeStep,
  AfterMergeConfig,
  AfterMergePlan,
  AfterMergeProposal,
  AfterMergeRun,
  AfterMergeStepResult,
  AfterMergeEditor,
  AfterMergeChange,
  AfterMergeView,
} from "./after-merge.js";
export { nextCrewFire, validateCrewSchedule, crewScheduleLabel } from "./crew-schedules.js";
export type { CrewSchedule, CrewScheduleInput } from "./crew-schedules.js";
export type {
  TaskKind,
  Autonomy,
  TaskStatus,
  PrerequisiteState,
  FollowUpState,
  FollowUpSource,
  TaskGates,
  Task,
  TaskSummary,
  TaskRunOptions,
  NewTask,
  TaskDiff,
  TaskDraft,
} from "./task.js";
export type {
  Finding,
  Report,
  VisualReview,
  AcceptanceResult,
  Screenshot,
  ValidationRun,
  ReviewCheckpoint,
} from "./report.js";
export type {
  CommandAccess,
  Repo,
  RepoTools,
} from "./repo.js";
export {
  COMMAND_ACCESS,
  COMMAND_ACCESS_DETAIL,
  COMMAND_ACCESS_LABEL,
  isCommandAccess,
} from "./repo.js";
export type {
  CommandEvidence,
  EventType,
  TaskEvent,
  BlockedCall,
  BlockedTool,
} from "./events.js";
export { isReasonedRefusal } from "./events.js";
export type {
  AgentState,
  Agent,
  RoleRunOptions,
  MaintenanceRole,
  MaintenanceRoleInfo,
} from "./crew.js";
export type {
  Lookout,
  LookoutInfo,
} from "./lookouts.js";
export type {
  RunKind,
  RunOutcome,
  RunUsage,
  AgentRun,
} from "./runs.js";
export type {
  SpendSlice,
  Analytics,
  RunPurpose,
  Overview,
  TaskDetail,
  RetentionSettings,
} from "./overview.js";
export { RUN_PURPOSE_LABEL } from "./overview.js";
export type {
  DriverName,
  DriverSettings,
  PostmortemSettings,
  PostmortemWhen,
  DriverInfo,
} from "./drivers.js";
export type {
  MergeOutcome,
} from "./merge.js";
export {
  ACTIVE_STATUSES,
  FINISHED_STATUSES,
  ALL_STATUSES,
  SHIPPED_STATUSES,
  isScheduled,
  UNSHIPPED_STATUSES,
  KIND_LABEL,
  AUTONOMY_LABEL,
  STATUS_LABEL,
  prerequisiteMet,
  followUpFor,
} from "./task.js";
export {
  acceptanceCheckRun,
  acceptanceFor,
  trimValidationRun,
  unmetAcceptance,
  visualReviewPending,
  visualReviewWaivedByPreApproval,
  completionReviewReason,
} from "./report.js";
export {
  MAINTENANCE_ROLES,
  isMaintenanceRole,
  MAINTENANCE_ROLE,
} from "./crew.js";
export {
  LOOKOUTS,
  LOOKOUT,
  isLookout,
  lookoutsLabel,
} from "./lookouts.js";
export {
  RUN_KIND_LABEL,
} from "./runs.js";
export {
  DRIVER_NAMES,
  DRIVER_LABEL,
  isDriverName,
  driverLabel,
  EFFORT_LEVELS,
  MODEL_SUGGESTIONS,
  POSTMORTEM_WHEN_LABEL,
  isTunable,
  settingsLabel,
  choosableDrivers,
} from "./drivers.js";
export {
  lastMergeOutcome,
} from "./merge.js";
export type { DiffLine, DiffHunk, DiffFile, ParsedDiff, SplitRow } from "./diff.js";
export { parseDiff, diffFiles, splitRows } from "./diff.js";
export { ruleLabel } from "./rules.js";
export type {
  OperatorRole,
  OperatorProfile,
  OperatorSummary,
  OperatorSession,
  InviteSummary,
  InviteCheck,
  AuthStatus,
  EventActor,
  AdminOnlySetting,
} from "./access.js";
export {
  ADMIN_ONLY,
  canAdminister,
  MIN_PASSWORD_LENGTH,
  USERNAME_PATTERN,
  MAX_NAME_LENGTH,
  normalizeUsername,
  describeClient,
  inviteLinkPath,
  actorLabel,
  isEventActor,
  eventActor,
} from "./access.js";
export type {
  RunnerSummary,
  RunnerJobKind,
  RunnerJobState,
  RunnerEventType,
  RunnerHeartbeat,
  RunnerHeartbeatReply,
  RunnerSiblingTask,
  RunnerFailedCheck,
  RunnerAgentJob,
  RunnerJob,
  RunnerEventBatch,
  RunnerResult,
} from "./runners.js";
export {
  RUNNER_JOB_KINDS,
  RUNNER_JOB_STATES,
  RUNNER_EVENT_TYPES,
  RUNNER_LIMITS,
  isRunnerOnline,
  runnerLabel,
} from "./runners.js";
