import type { SQL } from "bun";
import type { Hex } from "../../characters/index.ts";
import type { AgentSeed } from "../agents/agent-store.ts";
import type { AttachmentPort } from "../contract/attachments.ts";
import type {
	BackgroundTarget,
	ChannelClaim,
	ConversationPort,
	MessageObserver,
	ObserveFilter,
	QueuePort,
} from "../contract/channels.ts";
import type { ChatCommand } from "../contract/chat-command.ts";
import type { PlacePort, PlaceProvider } from "../contract/places.ts";
import type { Providers, ResolvedProviders } from "../contract/providers.ts";
import type { ServiceKey, Services } from "../contract/services.ts";
import type { ChatSurface, SurfacePort } from "../contract/surface.ts";
import type { Migration } from "../db/migrations.ts";
import type { TurnProgress } from "../domain/progress.ts";
import type {
	AgentTurnScope,
	ChannelKey,
	SessionPlan,
	SessionTool,
	ToolSelection,
} from "../domain/sessions.ts";
import type { HttpRoute, ListenerAddress } from "../http/listeners.ts";
import type { Locale } from "../i18n/index.ts";
import type { Speaker, Tier } from "../identity/speakers.ts";
import type { Logger } from "../kernel/log.ts";
import type {
	DirectChannelProvider,
	DirectChannels,
} from "../presence/direct-channels.ts";
import type { ConversationTurns } from "../routing/conversation-turns.ts";
import type { RunnerSettings } from "../runner/settings.ts";
import type { ToolTiers } from "../runtime/tool-tiers.ts";
import type { ShellEnv } from "../shared/child-env.ts";
import type { ToolContribution } from "./define.ts";
import type { ActionEvent, MemberJoinedEvent } from "./event-types.ts";
import type { HoldCheck, HoldRule } from "./holds.ts";

export type { ActionEvent, MemberJoinedEvent };

/** A long-lived part of a plugin. Services start in registration order and stop in reverse, so one registered earlier outlives those after it. */
export interface Service {
	name: string;
	start?(): Promise<void> | void;
	/**
	 * Starts once every service's `start` and the HTTP listeners are up, without holding up the boot: a failure is logged, heard
	 * as `serviceStarted` with `failed`, never fatal, and the other background starts still run. `stop` runs for it as for any service.
	 */
	startInBackground?(): Promise<void>;
	stop?(): Promise<void> | void;
	/** Work still running or waiting, one entry each; the shutdown drain waits until every list is empty. */
	busy?(): string[];
	/** As the shutdown begins to wait for work, before the drain: from here on the service should start no work of its own. */
	beginDrain?(): void;
	/**
	 * At the drain limit, ask the work listed by `busy` to stop gently. Return true if it needs
	 * the abort grace before `stop`, even if it is already stopping or only cleanup remains.
	 */
	abort?(): boolean;
}

/** How a service's background start ended. */
export type ServiceStartOutcome = "ready" | "failed";

/** A service's `startInBackground` ended, as a handler hears of it. */
export interface ServiceStartedEvent {
	/** The plugin that contributed the service. */
	plugin: string;
	service: string;
	outcome: ServiceStartOutcome;
}

/** One turn, as a handler hears of it: an agent's, or a conversation run through `context.turns`. */
export interface TurnEvent {
	/** The agent whose turn it is; absent for a conversation of another kind, such as a study room's. */
	agent?: string;
	/** The conversation's kind: "agent" for an agent's turn, else the kind the turn ran as, such as "owner" or "study". */
	kind: string;
	/** The channel the turn runs in: the agent's own, or a group's. */
	channel: ChannelKey;
	/** Who the turn is for. */
	speaker: Speaker | undefined;
	/** The group, for a member's turn in one. */
	group?: string;
}

/** How a turn ended. */
export interface TurnEndEvent extends TurnEvent {
	result: "ok" | "failed" | "stopped";
}

/** What a running turn wrote or ran, as a handler hears of it, between its start and its end. */
export interface TurnProgressEvent extends TurnEvent {
	progress: TurnProgress;
}

/** What a plugin may react to; a handler that throws is logged and never stops the others. */
export interface EventHandlers {
	/**
	 * A service's background start ended, in the order the services were contributed; the rest
	 * of the process runs either way. The agent server's is the `AGENT_TEAM_SERVICE` service of
	 * the `AGENT_SERVER_PLUGIN` plugin.
	 */
	serviceStarted?(event: ServiceStartedEvent): Promise<void> | void;
	/** An agent's turn, or a turn run through `context.turns`, began. */
	turnStarted?(turn: TurnEvent): Promise<void> | void;
	/** A turn that began ended, however it ended. */
	turnEnded?(turn: TurnEndEvent): Promise<void> | void;
	/**
	 * A turn run through `context.turns` wrote text or ran a tool, as it goes: text joined over a
	 * short interval, and each tool's name with a short preview of its arguments. Turns on a runtime
	 * without live progress report none.
	 */
	turnProgress?(event: TurnProgressEvent): Promise<void> | void;
	/** The team changed: an agent or group was created, edited, arranged, archived, or started over. */
	changed?(): Promise<void> | void;
	/**
	 * Something a person did through a plugin's surface, reported by any plugin through
	 * `context.events.action`: for example a support inbox's "assign", "reply" or "close". It names
	 * the kind, who did it and whether it worked, never the content.
	 */
	action?(event: ActionEvent): Promise<void> | void;
	/**
	 * Someone joined the Discord server. Reported only when the host's `discord.memberEvents` is
	 * on, which asks Discord for the privileged Server Members intent; otherwise never.
	 */
	memberJoined?(event: MemberJoinedEvent): Promise<void> | void;
	/** The shutdown drain ended, before any service stops; `left` is the work it gave up on. */
	shutdown?(left: readonly string[]): Promise<void> | void;
}

/** What the core reports to the plugins' handlers. */
export interface EventSink {
	turnStarted(turn: TurnEvent): void;
	turnEnded(turn: TurnEndEvent): void;
	/** Optional, so a sink of your own written before it still fits. */
	turnProgress?(event: TurnProgressEvent): void;
	changed(): void;
	/** Optional, as `turnProgress` is: a sink of your own written before it still fits. */
	action?(event: ActionEvent): void;
	/** Optional, as `action` is. */
	memberJoined?(event: MemberJoinedEvent): void;
}

/** What a prompt section is built for: one agent's turn. */
export interface PromptTurn {
	agent: { name: string; displayName: string };
	/** Who the turn is for; undefined between turns. */
	speaker: Speaker | undefined;
	scope: AgentTurnScope;
}

/** A section a plugin adds to every agent turn's system prompt. */
export interface PromptSection {
	name: string;
	/** The section's text for the turn, or undefined to add nothing. */
	build(turn: PromptTurn): string | undefined;
}

/**
 * The system prompt of every non-agent conversation of one kind. A conversation's kind is the
 * string its claim returns from `startFresh` and passes as `kind` to `context.turns.run`.
 */
export interface Persona {
	/** The conversation kind the prompt is for; "agent" is reserved for the agent server's own. */
	kind: string;
	/**
	 * The prompt text, read when a conversation's session is made, so text from the message catalog
	 * is in the host's language.
	 */
	prompt(): string;
	/**
	 * Whose memory its conversations read: `"speaker"` (the default), the conversation's person in a
	 * private one and each turn's speaker in a shared one, or `"none"`: no memory tools and no
	 * memory in the prompt.
	 */
	memory?: "speaker" | "none";
}

/** What a plugin adds to the process; a plugin that adds nothing is refused. */
export interface Contribution {
	services?: Service[];
	events?: EventHandlers;
	/** Handlers on the host's HTTP listeners. */
	http?: HttpRoute[];
	/** Rules deciding which tool calls wait for the owner's approval, asked in contribution order. */
	holdRules?: readonly HoldRule[];
	/** Pi packages every conversation session loads, in contribution order. */
	piPackages?: readonly string[];
	/** The Pi extension commands of `piPackages` or `sessionTools` that are safe to run from an owner's chat message; none is listed until declared. */
	chatCommands?: readonly ChatCommand[];
	/** Extensions of every conversation session, placed by phase around the core's own. */
	sessionTools?: readonly SessionTool[];
	/** The channels whose conversations the plugin owns. */
	channels?: readonly ChannelClaim[];
	/**
	 * Chat networks the plugin connects the host to, one per channel-key prefix. Each starts as a
	 * service named `surface:<prefix>` before the plugin's own services.
	 */
	surfaces?: readonly ChatSurface[];
	/**
	 * What the plugin's surfaces hold of the agent team's places, one provider per surface across
	 * every plugin. A surface that hosts agent rooms (`agentRooms: true`) needs none: the host
	 * derives one from it. A provider for a surface no plugin registers is refused.
	 */
	places?: readonly PlaceProvider[];
	/**
	 * The system prompts of conversation kinds the plugin owns, one per kind. A plugin that owns the
	 * owner's own conversations contributes the `"owner"` kind's prompt; without one those
	 * conversations start with an empty system prompt.
	 */
	personas?: readonly Persona[];
	/**
	 * Tools startup refuses to run without, besides those each session tool requires: the host's
	 * preflight builds a session and fails when one of these names is not registered. Merged over
	 * every plugin, each name once.
	 */
	requiredTools?: readonly string[];
	/**
	 * The background targets the plugin's claims answer, one per name across every plugin: a
	 * schedule or delegated task names one, and a turn for a target nobody contributes is skipped.
	 */
	backgroundTargets?: readonly BackgroundTarget[];
	/**
	 * Ways to reach a person on their own, such as a chat network's direct messages, one per name
	 * across every plugin. The host reaches a person through the first, in contribution order,
	 * that reaches them: `notify` sends there, and a conversation no chat surface carries keeps its
	 * schedules and delegated reports in the creator's.
	 */
	directChannels?: readonly DirectChannelProvider[];
	/** Lines the agent server's dashboard shows under its title, such as links, in contribution order. */
	dashboard?: readonly string[];
	/** Tools the plugin adds, each with the lowest tier that may use it; built with `defineTool`. */
	tools?: readonly ToolContribution[];
	/**
	 * The lowest tier that may use each of the plugin's raw session tools, by tool name: the tools
	 * its `sessionTools` extensions register. An operator's `toolTiers` still wins; a tool nobody
	 * names needs the owner. Two plugins naming one tool is a PluginError; use `tools` instead
	 * when `defineTool` builds the tool.
	 */
	toolTiers?: Readonly<Record<string, Tier>>;
	/** Agents created on the first start; one already stored is never overwritten. */
	seeds?: readonly AgentSeed[];
	/** Sections added to every agent turn's system prompt, in contribution order. */
	prompt?: readonly PromptSection[];
	/**
	 * Tools and tool groups every agent turn carries besides its own, read before each turn so a
	 * set that changes while the process runs, such as connected servers, stays current.
	 */
	agentSelection?: () => ToolSelection;
	/** Replaces only this plugin's `agentSelection` in a fixed entry's own room.
	 * Receives the agent's stable name, including the coordinator on a mixed team.
	 * Read per turn; neither registers tools nor grants permission to use them. */
	fixedEntrySelection?: (name: string) => ToolSelection;
}

/** The parts a contribution may have; any other key is a mistake the host names. */
export const CONTRIBUTION_KEYS = [
	"services",
	"events",
	"http",
	"holdRules",
	"piPackages",
	"chatCommands",
	"sessionTools",
	"channels",
	"surfaces",
	"places",
	"personas",
	"backgroundTargets",
	"directChannels",
	"dashboard",
	"tools",
	"toolTiers",
	"seeds",
	"prompt",
	"agentSelection",
	"fixedEntrySelection",
	"requiredTools",
] as const satisfies readonly (keyof Contribution)[];

/** The session parts the host links from every plugin's contributions once all are set up. */
export interface LinkedSessions {
	/** Every contributed hold rule, asked in contribution order until one describes the call. */
	holds: HoldCheck;
	/** Every contributed Pi package in contribution order, each once. */
	piPackages: readonly string[];
	plan: SessionPlan;
	/** The agents every plugin seeds, in contribution order. */
	seeds: readonly AgentSeed[];
	/** Every plugin's prompt sections, in contribution order. */
	prompt: readonly PromptSection[];
	/** The prompt of a conversation kind, from the plugin that contributes its persona; undefined when none does. */
	persona(kind: string): string | undefined;
	/** Whose memory conversations of the kind read, as its persona declares; "speaker" when it declares none. */
	personaMemory?(kind: string): "speaker" | "none";
	/** Every tool name plugins require at startup, each once. */
	requiredTools: readonly string[];
	/** The tools plugins defined for agents, by name. */
	agentTools: readonly string[];
	/** Those of `agentTools` a temp knight's turns leave out. Optional, because a host that links sessions by hand may leave it out, and then none is withheld. */
	agentToolsWithheldFromHelpers?: readonly string[];
	/** Every plugin's agent selection merged, read before each agent turn. */
	agentSelection(): ToolSelection;
	/** As `agentSelection`, with each opting-in plugin's replacement for the given fixed entry. */
	fixedEntrySelection?(name: string): ToolSelection;
	/** Told which commands each built session registers, so only declared commands that exist are listed; a host that links sessions by hand may leave it out, and then no declared command is listed. */
	chatCommands?: {
		loaded(
			commands: readonly {
				invocationName: string;
				sourceInfo: { path: string; baseDir?: string };
			}[],
		): void;
	};
}

/** What the agents' turns may use of the machine: "full" has the shell and file tools, "chat-only" none (`agentServer: { tools: "chat-only" }`). */
export type AgentTools = "full" | "chat-only";

/** The host's own locale and time zone, as its plugins read them. */
export interface HostEnv {
	readonly locale: Locale;
	/** The IANA zone the host was configured with. */
	readonly timeZone: string;
	/** The current instant. */
	now(): Date;
	/**
	 * The host's scratch dir, when it has one: the agents' TMPDIR, where writes and removals run
	 * without a hold. Plugins that run shells of their own (coding workers) give it to them too.
	 */
	readonly scratchDir?: string;
	/**
	 * The six skin tones the host draws its agents' characters with, which `CharacterSpec.skin`
	 * indexes: the package's own unless the host configured `characters.skins`. A plugin that
	 * draws a character passes them as `composeSvg`'s `skins` option, so every picture of an
	 * agent wears the same ones.
	 */
	readonly characterSkins: readonly Hex[];
	/**
	 * Whether the agents' turns carry the shell and file tools. A plugin whose tools reach the host
	 * checks it before it offers them to agents; under "chat-only" the host refuses to start with a
	 * plugin that declares `hostAccess`.
	 */
	readonly agentTools: AgentTools;
	/** What the agents' shell gets of the host's environment besides `SHELL_ENV_NAMES`; plugins that run shells of their own (coding workers) give them the same. */
	readonly shellEnv?: ShellEnv;
	/**
	 * The runner, with its defaults, when the host configures one: every conversation but the
	 * owner's own then runs `bash`, `read`, `edit` and `write` in it, so a plugin that checks its
	 * conversations' selections against `agentTools` lets those tools through for a persona the
	 * runner serves, as the web chat does.
	 */
	readonly runner?: RunnerSettings;
}

/** What the host gives every plugin. */
export interface PluginContext {
	logger: Logger;
	/** The host's locale and time zone, fixed for the run. */
	env: HostEnv;
	/** The linked session parts; throws NotLinkedError when called during setup. */
	sessions(): LinkedSessions;
	/** The one channel queue every conversation and channel operation shares. */
	queue: QueuePort;
	/** What each tool needs; plugin tools are added when the host links, so ask at use time. */
	toolTiers: ToolTiers;
	/** Where the core reports turns and team changes, for every plugin's handlers. */
	events: EventSink;
	/** The claimed channels' conversations; calls during setup throw NotLinkedError. */
	conversations: ConversationPort;
	/**
	 * Hears every inbound message the filter matches, whichever claim owns its channel, without
	 * admitting, blocking or delaying it: the observer runs after routing has begun and cannot
	 * change the message the claims get. It hears what the router considers: people's messages,
	 * those of a bot the host lists as a peer, and an integration's (such as a webhook's) with
	 * `integration` set; never an unlisted bot's, never the assistant's own, and never a message
	 * in a channel no claim owns. It does not hear direct conversations unless the filter says
	 * `includeDirect`, and not the rooms of a surface that hosts agent rooms unless the filter
	 * names that surface. The message is a copy without a `speaker`, as no one is resolved for an
	 * observer. Observers see untrusted text from other people: keep it out of logs, hold it no
	 * longer than needed, and treat it as private to the people who wrote it. A throw or rejection
	 * is logged and never reaches routing or another observer. Returns a function that stops it.
	 * May be called during setup.
	 */
	observe(filter: ObserveFilter, observer: MessageObserver): () => void;
	/**
	 * Files a plugin takes from a person outside a turn, such as an upload, kept for a conversation
	 * until a turn uses them; a call throws PluginError when the host has no `dataDir`.
	 */
	attachments: AttachmentPort;
	/** Every contributed chat surface, chosen by a channel's prefix; calls during setup throw NotLinkedError. */
	surfaces: SurfacePort;
	/** Every plugin's direct channels, which reach a person on their own; calls during setup throw NotLinkedError. */
	directChannels: DirectChannels;
	/** The place providers of the agent team, chosen by surface or by a channel's prefix; calls during setup throw NotLinkedError. */
	places: PlacePort;
	/** Runs conversation turns of any kind over the runtime and the surfaces; calls during setup throw NotLinkedError. */
	turns: ConversationTurns;
	/** The host's one connection pool, migrated before any setup; throws PluginError without a database. */
	database(): SQL;
	/**
	 * The services plugins provide to each other, read by key: `services.get(SCHEDULES)`. Reading one
	 * before its plugin has set up throws a PluginError naming the plugin to register first.
	 */
	services: Services;
	/** Each provider slot, from the plugin that fills it or the core's default; `filled` names the slots a plugin fills. */
	providers: ResolvedProviders;
	/** Every plugin's dashboard lines, in contribution order; throws NotLinkedError during setup. */
	dashboard(): readonly string[];
	/** The declared chat commands a loaded extension of the declaring plugin registers, in contribution order; throws NotLinkedError during setup. */
	chatCommands(): readonly ChatCommand[];
	/**
	 * The credential the host's model login holds for a provider, such as `openai-codex`: the same
	 * login the agents use. Resolves to `undefined` when the host has none for that provider, and
	 * never throws for that. The value is a secret: keep it out of logs and error messages.
	 */
	apiKey(provider: string): Promise<string | undefined>;
	/**
	 * Where the host's listener `id` serves, as configured: a unix socket (with its mode) or a TCP
	 * port (with its hostname, absent when the host did not set one). `undefined` for an id the
	 * host has no listener for. A plugin that serves without authentication reads it to refuse an
	 * address that reaches beyond the machine.
	 */
	listener(id: string): Readonly<ListenerAddress> | undefined;
}

/** An identity a plugin's own credential stands for, such as the bearer token of an endpoint it serves, and the principal it speaks as. */
export interface PluginIdentity {
	/**
	 * Written `token:<subject>`, such as `token:remote-mcp`. Only the `token` provider is accepted:
	 * a surface's identity, such as `discord:` or `oidc:`, is a person's own account, linked by
	 * `access.owners` or the CLI, and any other provider stops the boot with a ConfigError.
	 */
	identity: string;
	/** The id of the principal it stands for; the primary owner, the first of `access.owners`, when absent. */
	principal?: string;
}

export interface RoundtablePlugin {
	name: string;
	/** The plugin's tables; the host runs every plugin's, in registration order, before any setup. */
	migrations?: readonly Migration[];
	/**
	 * Identities the plugin's own credentials stand for, read before any setup. At every boot the
	 * identity plugin links each to its principal as the plugin's (`roundtable principal list` shows
	 * them as `plugin`), moves one bound to another principal than at the last boot, and unlinks one
	 * no plugin declares any more. An identity of a provider other than `token`, one linked to
	 * someone else, another plugin's, a principal that does not exist, or the system principal stops
	 * the boot with a ConfigError. A declared
	 * identity is never admitted or claimed at a first contact, and `IDENTITY.principalOf` reads
	 * whom it stands for.
	 */
	identities?: readonly PluginIdentity[];
	/** The provider slots the plugin fills, resolved before any setup; two plugins cannot fill one slot. */
	providers?: Partial<Providers>;
	/**
	 * The services this plugin's setup provides with `context.services.provide`; the host reads the
	 * list before any setup, and refuses the plugin when setup returns without providing one.
	 */
	provides?: readonly ServiceKey<unknown>[];
	/**
	 * The services this plugin's setup reads with `get`, so the host can check them before any
	 * setup and any migration: a key no registered plugin provides, or one provided by a plugin
	 * registered after this one, is a PluginError that names both plugins and the fix. A service
	 * read only after startup, from a callback, is `services.lazy` instead, which does not depend
	 * on order. Leave out a service read with `find`, since that one may be absent.
	 */
	requires?: readonly ServiceKey<unknown>[];
	/**
	 * Services this plugin replaces. The host drops the plugin that provides them and sets this one
	 * up where it stood, so it may read what the plugins before that place provide and nothing
	 * after. It refuses a key no other plugin provides, a key two plugins replace, a service
	 * replaced but not listed in this plugin's `provides`, and a partial replacement, where the
	 * dropped plugin provides a service this one does not replace.
	 */
	replaces?: readonly ServiceKey<unknown>[];
	/**
	 * Marks a plugin whose tools reach the host's machine, such as one that runs shells or edits
	 * its files for the agents. A host that configures `agentServer: { tools: "chat-only" }`
	 * refuses to start with one registered, with a ConfigError that names the plugin.
	 */
	hostAccess?: true;
	setup(context: PluginContext): Promise<Contribution> | Contribution;
	/**
	 * Runs once every plugin is set up and linked, before any service starts; a failure stops the
	 * boot, so a broken setup never reaches Discord. The Discord plugin composes the slash commands
	 * here, so a plugin adds its own from setup.
	 */
	preflight?(): Promise<void> | void;
}

export {
	refuseRemovedEvents,
	refuseRemovedFields,
	refuseRemovedParts,
	refuseRemovedSurfaceMethods,
} from "./plugin-removed.ts";
