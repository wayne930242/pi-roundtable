// The plugin author's stable entry; internals remain behind package exports.
export {
	AGENT_SERVER_PRIORITY,
	OWNER_TARGET,
} from "./core/agents/agent-claim.ts";
export {
	type Agent,
	type AgentGroup,
	type AgentSeed,
	type AgentStatus,
	characterOf,
	helperSurface,
	isHelper,
} from "./core/agents/agent-rules.ts";
export type { AvatarMode } from "./core/agents/agent-tools.ts";
export type { HelpersEnded, HelperTeam } from "./core/agents/helper-ops.ts";
export {
	type HelperPreset,
	MAX_HELPER_PRESETS,
	type OwnedPreset,
	type PresetOverview,
	type PresetRecruits,
	type PresetSharing,
	type UsablePreset,
} from "./core/agents/helper-presets.ts";
export type { RouteKind, RoutingTable } from "./core/agents/routes.ts";
export {
	agentRoomKey,
	groupRoomKey,
	roomOf,
} from "./core/agents/team-keys.ts";
export type {
	AgentStatus as TeamAgentStatus,
	GroupStatus,
	TeamPlace,
	TeamStatus,
} from "./core/agents/team-status.ts";
export { MAX_ATTACHMENT_BYTES } from "./core/attachments/attachment-fetcher.ts";
export type { AttachmentRetention } from "./core/attachments/attachment-retention.ts";
export type {
	ToolAttachment,
	ToolAttachmentInfo,
} from "./core/attachments/tool-attachment.ts";
export {
	AGENT_SERVER_PLUGIN,
	AGENT_TEAM_SERVICE,
	LOCAL_TEAM_ID,
} from "./core/builtin/agent-server.ts";
export { TASK_LEDGER, taskLedger } from "./core/builtin/task-ledger.ts";
export type {
	AccessConfig,
	AccessOwnerConfig,
	AccessTierConfig,
} from "./core/config/access.ts";
export type { AttachmentsConfig } from "./core/config/attachments.ts";
export type {
	AdapterConfig,
	BackgroundConfig,
	DiscordConfig,
	Pronouns,
	RoundtableConfig,
	TierConfig,
} from "./core/config/config.ts";
export type { ConversationsConfig } from "./core/config/conversations.ts";
export type { HelpersConfig } from "./core/config/helpers.ts";
export type { LimitsConfig } from "./core/config/limits.ts";
export type {
	PeerBotEntry,
	PeerBotsConfig,
} from "./core/config/peer-bots.ts";
export type { ProfilesConfig } from "./core/config/profiles.ts";
export type {
	AgentRoutes,
	PlaceTarget,
	RoutingConfig,
	SurfaceRouting,
} from "./core/config/routing.ts";
export type { SkillsConfig } from "./core/config/skills-config.ts";
export {
	type Admission,
	type AgentRuntime,
	type AgentSessions,
	type AttachmentContent,
	type AttachmentFile,
	type AttachmentPort,
	type AttachmentRef,
	AttachmentRefusal,
	type AttachmentRefusalCode,
	type AttachmentUpload,
	type BackgroundRunsAs,
	type BackgroundTarget,
	type BackgroundTurn,
	type ChannelAttachmentBytes,
	type ChannelAttachmentErrorCode,
	type ChannelAttachmentReader,
	type ChannelAttachmentRequest,
	type ChannelClaim,
	type ChannelContextSource,
	type ChannelContextSourceAttachment,
	type ChannelContexts,
	type ChannelContextVerdict,
	type ChatCommand,
	type ChatSurface,
	type ContextUse,
	type ConversationKind,
	type ConversationPort,
	channelKey,
	type ExpiredAttachments,
	type ExpireUsedOptions,
	type HeldActionStore,
	type ImageDrawer,
	type InboundMessage,
	type Judge,
	type LoadedSkill,
	type MessageObserver,
	type ObserveFilter,
	type PlaceAuthor,
	type PlaceCheck,
	type PlaceKind,
	type PlacePort,
	type PlacePost,
	type PlaceProvider,
	type PlaceRef,
	type PlaceSpec,
	type PollLimits,
	type PollResults,
	type PollVoter,
	type Providers,
	parseChannelKey,
	QUEUED_MARK,
	type QueuedBy,
	type QueuedChange,
	type QueuedMessage,
	type QueuePort,
	type ReferenceImage,
	type ResolvedProviders,
	ROOM_LAYOUT,
	type RoomGroupsView,
	type RoomLayoutService,
	type RuntimeDeps,
	type RuntimeFactory,
	type ScheduledOutcome,
	type ServiceKey,
	type Services,
	STEERED_MARK,
	type StopHandle,
	type StopOptions,
	type SurfaceApprovalInput,
	type SurfaceMessageEvents,
	type SurfacePoll,
	type SurfacePolls,
	type SurfacePort,
	type SurfaceThreads,
	serviceKey,
	type ToolArgument,
	type TurnApproval,
	type TurnAttachmentOptions,
} from "./core/contract/index.ts";
export type {
	ConversationRecord,
	ConversationRegistration,
	ConversationRegistry,
	ConversationVisibility,
} from "./core/conversations/conversation-registry.ts";
export type { Migration, MigrationReport } from "./core/db/migrations.ts";
export { migrateDatabase } from "./core/db/migrations.ts";
export type {
	AttachmentFailure,
	ModelImage,
	StoredAttachment,
	TurnAttachments,
} from "./core/domain/attachment.ts";
export { NO_ATTACHMENTS } from "./core/domain/attachment.ts";
export type { BlockTextFlavor } from "./core/domain/block-support.ts";
export type {
	ClientCallError,
	ClientCallOptions,
	ClientCallResult,
	ClientPart,
	ClientPort,
} from "./core/domain/client.ts";
export type {
	HeldCall,
	IntercomCard,
	OutboundReply,
	PendingConfirmation,
	PostAuthor,
	ReplyFile,
	TranscriptEntry,
	TurnResult,
} from "./core/domain/conversation.ts";
export {
	AgentRunError,
	ConfigError,
	DelegationError,
	IdentityError,
	MemoryError,
	ScheduleError,
} from "./core/domain/errors.ts";
export type {
	InterimMessage,
	InterimPosts,
	InterimTextMode,
} from "./core/domain/interim.ts";
export type { ThinkingLevel, ThinkingSetting } from "./core/domain/models.ts";
export type { TurnConversation, TurnRequest } from "./core/domain/ports.ts";
export type { HoldRefusal, TurnProgress } from "./core/domain/progress.ts";
export type { RoundEnd, RoundProgress } from "./core/domain/round.ts";
export type {
	AgentTurnScope,
	ChannelKey,
	SessionContext,
	SessionConversation,
	SessionPlan,
	SessionTool,
	SessionToolSnapshot,
	ToolSelection,
	TransientTask,
	TurnSelection,
} from "./core/domain/sessions.ts";
export { isLedgerTool, taskConversationOf } from "./core/domain/task-entry.ts";
export type { TurnCause, TurnEnding, TurnHandle } from "./core/domain/turn.ts";
export {
	type TurnLimit,
	type TurnTimeout,
	type TurnTimeoutEnd,
	TurnTimeoutError,
} from "./core/domain/turn-timeout.ts";
export type {
	DefinedRoundtable,
	DefineOverrides,
} from "./core/host/define-roundtable.ts";
export { defineRoundtable } from "./core/host/define-roundtable.ts";
export type { DrainOptions } from "./core/host/drain.ts";
export type { HostEnvironment, RoundtableOptions } from "./core/host/host.ts";
export { Roundtable } from "./core/host/host.ts";
export type { RegistrationReport } from "./core/host/host-registration.ts";
export type {
	HttpRoute,
	ListenerAddress,
	ListenerConfig,
} from "./core/http/listeners.ts";
export { DEFAULT_MAX_REQUEST_BODY_BYTES } from "./core/http/listeners.ts";
export type {
	RouteSocket,
	WebSocketAccept,
	WebSocketRoute,
	WebSocketSendResult,
} from "./core/http/websocket.ts";
export type { Locale } from "./core/i18n/index.ts";
export type {
	AccessOwner,
	AccessRules,
	AccessTier,
	Provisioning,
	ProvisioningRule,
	SelfLinkRules,
} from "./core/identity/access-policy.ts";
export type { ActorFacts } from "./core/identity/actor-facts.ts";
export type { IdentityLinks } from "./core/identity/identity-links.ts";
export type { IdentityService } from "./core/identity/identity-service.ts";
export type {
	IdentityLink,
	IdentityRef,
	LinkSource,
	Principal,
	RoleGrant,
	RoleSource,
} from "./core/identity/principal-store.ts";
export { SYSTEM_PRINCIPAL } from "./core/identity/principal-store.ts";
export type {
	PersonDisplay,
	PersonProfiles,
	ProfileRules,
	ProfileSource,
} from "./core/identity/profiles.ts";
export type { Speaker, Tier } from "./core/identity/speakers.ts";
export { THE_SPEAKER, TIERS } from "./core/identity/speakers.ts";
export type {
	Approval,
	ApprovalDetails,
	ApprovalFile,
	ApprovalOptions,
	ApprovalWording,
	ApprovedBy,
	AskOption,
	AskSupport,
	LateAnswer,
	OwnerAnswer,
	OwnerPrompts,
	OwnerQuestion,
	PromptScope,
	Prompts,
	PromptWait,
	Questionnaire,
	QuestionnaireAnswer,
} from "./core/interactions/prompts.ts";
export { promptScope, withdrawalNote } from "./core/interactions/prompts.ts";
export {
	checkAnswer,
	checkQuestionnaireAnswer,
	QUESTIONNAIRE_LIMITS,
	SINGLE_QUESTION,
	shapeFor,
	validateQuestionnaire,
} from "./core/interactions/questionnaire.ts";
export type { JudgeModel } from "./core/judging/model-judge.ts";
export {
	HostStoppingError,
	JudgeError,
	MigrationError,
	NotLinkedError,
	PluginError,
	ProviderError,
} from "./core/kernel/errors.ts";
export type { LogEntry, LogFn, Logger } from "./core/kernel/log.ts";
export type {
	AutoApproval,
	ConversationMode,
	ConversationModes,
	ModeChange,
} from "./core/modes/conversation-modes.ts";
export {
	type DelegationJob,
	type DelegationOutcome,
	type LedgerTask,
	MEMORY_KINDS,
	type Memory,
	type MemoryKind,
	type NewSchedule,
	type OpenTaskConversation,
	PRECHECK_SCRIPT_CHARS,
	PRECHECK_TIMEOUT_MS,
	type Precheck,
	type PrecheckContext,
	type PrecheckFinding,
	type PrecheckRegistry,
	type PrecheckResult,
	type PrecheckScope,
	type PrecheckScriptContext,
	type PrecheckScriptRunner,
	type PrecheckTool,
	PromptConflictError,
	type PromptDocumentSpec,
	type PromptDocuments,
	type PromptDocumentView,
	type PromptHandle,
	type PromptMemory,
	type PromptVersion,
	type Recurrence,
	type ResolvedSkill,
	type Schedule,
	type ScheduleChange,
	type SkillCatalogEntry,
	SkillConflictError,
	type SkillDocument,
	type SkillGroup,
	type SkillSet,
	type SkillSource,
	type SkillVersion,
	type StandingRecurrence,
	type TaskApprovalLocation,
	type TaskApprovalPolicy,
	type TaskChange,
	type TaskConversation,
	type TaskLedger,
	TaskLedgerError,
	type TaskLedgerView,
	type TaskRunLease,
	type TaskSession,
	type TaskSessionResolver,
	type TaskStatusCard,
	type TaskSummary,
	type TaskTurnLease,
	type Weekday,
} from "./core/modules/index.ts";
export type {
	ActionEvent,
	AgentTools,
	Contribution,
	EventHandlers,
	EventSink,
	HostEnv,
	LinkedSessions,
	MemberJoinedEvent,
	Persona,
	PluginContext,
	PluginIdentity,
	PromptSection,
	PromptTurn,
	RoundtablePlugin,
	Service,
	ServiceStartedEvent,
	ServiceStartOutcome,
	TurnEndEvent,
	TurnEvent,
	TurnProgressEvent,
} from "./core/plugin-api/plugin.ts";
export {
	AGENT_INBOX,
	AGENTS,
	type AgentChange,
	type AgentDirectory,
	type AgentInbox,
	type AgentServer,
	type AgentTeam,
	type AgentWorkspace,
	type AvatarStudio,
	BACKGROUND_TURNS,
	type BackgroundTurns,
	CHANNEL_CONTEXT,
	COMPLETIONS,
	CONVERSATIONS,
	type Completions,
	DELEGATION,
	type DelegationRequest,
	type Delegator,
	IDENTITY,
	IDENTITY_LINKS,
	type InboxMessage,
	type InboxReceipt,
	MEMORY,
	type MemoryStore,
	MODES,
	type NewAgent,
	PRECHECKS,
	PROFILES,
	PROMPTS,
	RUNTIME,
	SCHEDULES,
	type ScheduleStore,
	SKILLS,
	type SkillRegistry,
	type SpeakerMemory,
	THREADS,
	WORKER_SESSIONS,
	type WorkerSessionRequest,
	type WorkerSessions,
} from "./core/plugin-api/services.ts";
export {
	type ClassedHold,
	definePlugin,
	defineTool,
	type HoldCheck,
	type HoldContext,
	type HoldDescription,
	type HoldRule,
	isPrivateTool,
	type ManagedAccess,
	type ManagedAdmission,
	type ManagedApprovals,
	type ManagedBinding,
	type ManagedCall,
	type ManagedCard,
	type ManagedCheck,
	type ManagedGrace,
	type ManagedOccasion,
	type ManagedOrigin,
	type ManagedRef,
	type ManagedSource,
	type ManagedTool,
	type PrivateToolSpec,
	type PrivateToolTurn,
	type ToolContribution,
	type ToolOutput,
	ToolRefusal,
	type ToolSpec,
	type ToolTurn,
} from "./core/plugin-api/tool-entry.ts";
export type {
	DirectChannelProvider,
	DirectChannels,
	DirectReach,
} from "./core/presence/direct-channels.ts";
export type {
	ConversationTurnInput,
	ConversationTurns,
} from "./core/routing/conversation-turns.ts";
export type {
	RunnerConfig,
	RunnerDriverConfig,
	RunnerSettings,
} from "./core/runner/settings.ts";
export type { ToolTiers, ToolTierTable } from "./core/runtime/tool-tiers.ts";
export type { ShellEnv, ShellEnvConfig } from "./core/shared/child-env.ts";
export {
	PERSONAL_TARGET,
	type PerPrincipalLimits,
} from "./core/shared/personal-target.ts";
export { POLL_TARGET } from "./core/shared/poll-target.ts";
export {
	attachReplyFile,
	REPLY_FILE_LIMITS,
	ReplyFileError,
	withReplyFiles,
} from "./core/shared/reply-files.ts";
export type {
	WorkspaceFile,
	WorkspaceFiles,
} from "./core/shared/workspace-files.ts";
