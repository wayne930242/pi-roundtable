// Helpers for owner commands, claims, and naming existing core parts; versioned like the main entry.

export type {
	AssembledTurn,
	ChannelQueue,
	CollectAttachments,
	ContextFileOptions,
	TurnAssembly,
	TurnAssemblyOptions,
	TurnContextPolicy,
	TurnContextReader,
} from "./channels.ts";
export {
	answersAuthor,
	attachmentsOf,
	channelQueue,
	channelSegment,
	discordKey,
	ImagePreparationError,
	outcome,
	ownerAttachmentDir,
	ownQuestion,
	prepareImageBytes,
	SQUARE_PNG_MAX_SIDE,
	type SquarePngOptions,
	settleTurn,
	squarePng,
	turnAssembly,
	withAttachmentsBlock,
	withReference,
} from "./channels.ts";
export { renderCharacterPng } from "./characters.ts";
export type {
	CompactionEngine,
	CompactionHistory,
	LatestCompaction,
	MemoryView,
} from "./compaction.ts";
export {
	bridgeHistoryHidesMemory,
	COMPACT_HEADROOM_TOKENS,
	CompactionTiers,
	carriesMemory,
	compactionEngine,
	HARD_COMPACT_TOKENS,
	hidesPrivateExchange,
	MEMORY_TURN_ENTRY,
	memoryProjection,
	privateCompaction,
	recordMemoryTurn,
	SOFT_COMPACT_TOKENS,
	summaryProjection,
} from "./compaction.ts";
export { scrubDiagnostic } from "./diagnostics.ts";
export type {
	ChoiceAnswer,
	ChoiceQuestion,
	ModelRef,
	OwnerIdentity,
	ScoreQuestion,
	YesNoQuestion,
} from "./domain.ts";
export {
	AgentError,
	AUTO_THINKING,
	formatModelRef,
	parseModelRef,
	THINKING_LEVELS,
	thinkingLabel,
} from "./domain.ts";
export {
	confirmationForSpeaker,
	HOLD_DESCRIBE_TIMEOUT_MS,
	holdChain,
	mayConfirmSpeakerHolds,
	YOLO_NEVER_CLASS,
} from "./holds.ts";
export type {
	CodexFetch,
	CodexImage,
	CodexImageRequest,
	CodexImagesOptions,
} from "./images.ts";
export {
	CODEX_IMAGE_MODEL,
	CODEX_IMAGES_PROVIDER,
	createCodexImages,
	drawCodexImage,
	ImageNotGeneratedError,
} from "./images.ts";
export type {
	JevCompactInput,
	JevCompactOptions,
	JevCompactOutcome,
	JevCompactor,
	JevCompactRequest,
	JevExtensionOptions,
	JevSkipReason,
} from "./jev.ts";
export {
	isRuleLoad,
	JEV_COMPACTION_ENGINE,
	JEV_GOAL,
	JEV_PREVIOUS_SUMMARY_LIMIT_TOKENS,
	jevCompact,
	jevCompactionExtension,
	jevCompactor,
} from "./jev.ts";
export type { JevJudgeOptions } from "./jev-judge.ts";
export { jevJudge } from "./jev-judge.ts";
export type {
	EffortBrief,
	EffortJudgeOptions,
	EffortLevel,
	EffortPicker,
	PreviousTurn,
} from "./judging.ts";
export {
	effortJudge,
	JUDGE_WORK,
} from "./judging.ts";
export { searchTerms } from "./memory.ts";
export type {
	ScheduleToolContext,
	ScheduleToolName,
	ScheduleToolSpec,
	ScheduleToolWording,
} from "./mirror.ts";
export {
	callScheduleTool,
	DELEGATE_TOOL,
	DELEGATE_TOOL_SPEC,
	isScheduleTool,
	SCHEDULE_TOOLS,
	scheduleToolSpecs,
} from "./mirror.ts";
export { oidcIdentity, oidcProvider } from "./oidc.ts";
export type {
	OpsAlert,
	OpsAlertKind,
	OpsAlertsOptions,
	OpsRaiseOptions,
	OpsResolution,
	OpsSeverity,
	OpsSink,
} from "./ops-alerts.ts";
export { OpsAlerts } from "./ops-alerts.ts";
export type {
	PollResultAnswer,
	PollResultTurns,
	PollResultTurnsOptions,
} from "./polls.ts";
export { pollResultTurns } from "./polls.ts";
export {
	type BlockSupport,
	type ChannelSupport,
	chunksFor,
	headline,
	quietLinks,
	splitReply,
	supportOf,
	textFor,
	thinkingLine,
	zonedStamp,
} from "./presentation.ts";
export { isPublicAddress, packageDir, serveUnix } from "./process.ts";
export {
	childEnv,
	DEFAULT_SECRET_PATHS,
	DEFAULT_SHELL_PASS,
	maskSecrets,
	type PushPolicy,
	SECRET_NAME,
	SHELL_ENV_NAMES,
	SHELL_TOOLS,
	type ShellPolicy,
	secretMaskExtension,
	shellChildEnv,
	shellHoldRule,
	shellHoldRuleFor,
	YOLO_CARDED_SHELL_CLASSES,
} from "./shell.ts";
export {
	checkRepoName,
	SKILL_LIST_TOOL,
	skillListExtension,
} from "./skills.ts";
export type {
	AgentCategory,
	AgentChannelLookup,
	AgentChannels,
	AgentModels,
	AgentOps,
	AgentPost,
	AgentTurnRunner,
	AssistantLike,
	Backlog,
	CategoryLayout,
	ChannelMessage,
	DashboardBoard,
	DelegationWorker,
	EffortPolicy,
	EffortRequest,
	EffortRule,
	GroupMessage,
	Notifier,
	OwnerNotifier,
	SpeakerFacts,
	SpeakerPolicy,
	ThinkingPicker,
	ThreadHost,
} from "./support.ts";
export type {
	DispatchThread,
	DispatchThreads,
	DispatchThreadsOptions,
} from "./threads.ts";
export type {
	TextToolDef,
	ToolInput,
} from "./tools.ts";
export {
	activeToolsExtension,
	lastAssistant,
	requiredString,
	stringList,
	textOf,
	textToolsExtension,
	toolError,
	toolText,
} from "./tools.ts";
export type {
	CardLimits,
	InterimPosterOptions,
	McpEndpoint,
	McpToolHints,
	PromptSlot,
	VirtualServer,
} from "./worker.ts";
export {
	approvalCard,
	approvalDetails,
	archiveSessions,
	canonicalJson,
	InterimPoster,
	mcpAdapterExtension,
	mcpExtension,
	promptSlot,
	readAttachmentExtension,
	runWorkerTask,
	workTimeout,
} from "./worker.ts";
export { within } from "./workspace.ts";
