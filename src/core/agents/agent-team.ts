import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { CharacterInput } from "../../characters/index.ts";
import { helpersOf } from "../config/helpers.ts";
import type { ChannelKey, TurnResult } from "../domain/conversation.ts";
import { AgentError, ScheduleError } from "../domain/errors.ts";
import type { ThinkingSetting } from "../domain/models.ts";
import type { AgentTurnScope } from "../domain/ports.ts";
import type { TurnSelection } from "../domain/sessions.ts";
import { type Speaker, THE_SPEAKER } from "../identity/speakers.ts";
import type { PromptVersion } from "../modules/prompts/prompt-history.ts";
import type { ResolvedSkill } from "../modules/skills/skill-rules.ts";
import type { AgentOps, FormerChannelOps } from "../plugin-api/agent-ops.ts";
import type { AgentChange, AgentTeam } from "../plugin-api/services.ts";
import type { OpenTaskConversation } from "../plugin-api/task-conversation.ts";
import { isTaskScope } from "./agent-rules.ts";
import type { Agent } from "./agent-store.ts";
import {
	type AgentToolOptions,
	type AvatarMode,
	agentToolsExtension,
} from "./agent-tools.ts";
import { builtInHelpers } from "./helper-kinds.ts";
import type { HelperTeam } from "./helper-ops.ts";
import { ownerPresets, presetAction } from "./helper-preset-ops.ts";
import { allPresets, transferPreset } from "./helper-preset-overview.ts";
import { type Routes, routesOf } from "./routes.ts";
import { bindTaskApprovals } from "./task-approvals.ts";
import { openTaskConversation } from "./task-conversation.ts";
import { TeamEditing } from "./team-editing.ts";
import type { TeamHelpers } from "./team-helpers.ts";
import { coordinatorOf } from "./team-keys.ts";
import { TeamLifecycle } from "./team-lifecycle.ts";
import { TeamLooks } from "./team-looks.ts";
import type { AgentTeamOptions, TeamContext } from "./team-options.ts";
import { teamSystemPrompt } from "./team-prompt.ts";
import { TeamRooms } from "./team-rooms.ts";
import { teamSelection } from "./team-selection.ts";
import { type TeamStatus, teamStatus } from "./team-status.ts";
import { agentDetails, NO_CHANNELS, teamListText } from "./team-text.ts";
import { TeamTurns } from "./team-turns.ts";

export type { AgentTeamOptions } from "./team-options.ts";
export type { AgentStatus, GroupStatus, TeamStatus } from "./team-status.ts";

/**
 * The agent server: one definition per agent, with separate conversations in its places and tasks.
 * This team creates, changes, arranges, and archives agents and groups; its TeamTurns runs
 * their turns, group rounds, and messages between agents.
 */
export class AgentServerTeam implements AgentOps, AgentTeam {
	readonly #options: AgentTeamOptions;
	readonly #turns: TeamTurns;
	readonly #listeners: (() => void)[] = [];
	readonly #context: TeamContext;
	readonly #lifecycle: TeamLifecycle;
	readonly #editing: TeamEditing;
	readonly #looks: TeamLooks;

	constructor(options: AgentTeamOptions) {
		// One routing table for the team's turns and its editing.
		this.#options = { ...options, routes: routesOf(options) };
		this.#turns = new TeamTurns(
			{
				...this.#options,
				selection: (scope) => this.selection(scope),
				changed: () => this.#changed(),
			},
			() => this.#context,
		);
		this.taskConversation.withSubmission = this.#turns.taskInvocations.submit;
		bindTaskApprovals(
			this.taskConversation,
			this.#turns.taskInvocations,
			this.#options.queue,
			(scope) => this.selection(scope),
		);
		this.#context = {
			options: this.#options,
			turns: this.#turns,
			changed: () => {
				this.#changed();
				options.events?.changed();
			},
			modelOf: (name) => this.modelOf(name),
			retitle: (group) => this.#lifecycle.retitle(group),
			archiveHelpers: (names) => this.#lifecycle.helpers.archive(names),
		};
		this.#lifecycle = new TeamLifecycle(this.#context);
		this.#editing = new TeamEditing(this.#context);
		this.#looks = new TeamLooks(this.#context);
	}

	get teamId(): string {
		return this.#options.teamId;
	}

	/** @deprecated The team's id, which is not always a guild; read `teamId`. Removed in 1.0. */
	get guildId(): string {
		return this.#options.teamId;
	}

	/** Called when a turn starts or ends and when an agent or group changes. */
	onChange(listener: () => void): void {
		this.#listeners.push(listener);
	}

	#changed(): void {
		for (const listener of this.#listeners) listener();
	}

	/** Every active agent and group, with what each is doing now. */
	status(): Promise<TeamStatus> {
		return teamStatus(this.#context);
	}

	/** The agent or group that owns a place of the agent server: a stored place, or a room. */
	owns(channel: ChannelKey): "agent" | "group" | undefined {
		return this.#options.places.ownerKind(channel);
	}

	/** The coordinator's name: the entry channel's agent, else the configured one; undefined while none is active. */
	coordinator(): string | undefined {
		const { store, places } = this.#options;
		return coordinatorOf(store, places, this.#options)?.name;
	}

	/**
	 * Every key an agent or group is addressed by: its place on each provider's surface, in the
	 * order "auto" routing prefers (a stored place first when it has one); empty for an unknown name.
	 */
	roomsOf(name: string): ChannelKey[] {
		return this.#options.places.keysOf(name);
	}

	/** Where an agent or group is: its place on each surface that holds one, with that surface's name; empty for an unknown name. */
	placesOf(name: string): { surface: string; key: ChannelKey }[] {
		return this.#options.places.placesOf(name);
	}

	/** The tools every agent turn runs with: the plugins', plus the shell and agent tools. */
	selection(scope?: AgentTurnScope): TurnSelection {
		return teamSelection(this.#options, scope, () => this.coordinator());
	}

	/** The system prompt addition of an agent session, read before each of its runs. */
	systemPrompt(scope: AgentTurnScope): string {
		return teamSystemPrompt(this.#options, this.#turns, this.#images(), scope);
	}

	/** The model and thinking setting of an agent's next run: its own, or the assistant's. */
	modelOf(name: string): { model: string; thinking: ThinkingSetting } {
		const { store, models } = this.#options;
		const agent =
			this.#turns.taskHelpers.child(name)?.settings ?? store.agent(name);
		return {
			model: agent?.model ?? models.defaults.model,
			thinking: agent?.thinking ?? models.defaults.thinking,
		};
	}

	/** The assistant's model and thinking setting, which agents without their own follow. */
	defaultModel(): { model: string; thinking: ThinkingSetting } {
		return this.#options.models.defaults;
	}

	/** Models an agent can be set to: every one the host runs, `current` first when given. */
	async usableModels(current?: string): Promise<string[]> {
		const usable = await this.#options.models.usable();
		return current ? [current, ...usable.filter((m) => m !== current)] : usable;
	}

	/** Whether agents can be offered generate_image: an image provider is configured. */
	#images(): boolean {
		return this.#options.studio.canDraw !== false;
	}

	/** The agent tools of one agent session. */
	extension(scope: AgentTurnScope): ExtensionFactory {
		return agentToolsExtension(this, scope, THE_SPEAKER, {
			skills: this.#options.skills !== undefined,
			helpers: this.helpersOn(),
			builtIns: this.builtInHelpers().map((kind) => kind.name),
			arguments: this.#createArguments(),
			rooms: new TeamRooms(this.#options.store, () => this.#options.rooms?.()),
		});
	}

	/** What the surfaces' place providers add to the creation tools, merged over the stored providers in contribution order. */
	#createArguments(): NonNullable<AgentToolOptions["arguments"]> {
		const stored = this.#options.places.stored();
		return {
			agent: Object.assign({}, ...stored.map((p) => p.createArguments?.agent)),
			group: Object.assign({}, ...stored.map((p) => p.createArguments?.group)),
		};
	}

	/** The skill files an agent's sessions load, built-in ones included; none while the skills addon is off. */
	skillsOf(name: string): ResolvedSkill[] {
		return (
			this.#turns.taskHelpers.child(name)?.skills ??
			this.#options.skills?.carried(name).skills ??
			[]
		);
	}

	/**
	 * Another active agent's channel, for schedule_list: its room on the surface `near` is on when
	 * that surface hosts rooms, otherwise its primary place.
	 */
	channelOf(name: string, near?: ChannelKey): ChannelKey {
		try {
			this.#options.store.activeAgent(name);
			return this.#turns.routes.near(name, near);
		} catch (error) {
			throw new ScheduleError(
				error instanceof Error ? error.message : String(error),
			);
		}
	}

	/** The routing table: where work no person started lands. */
	get routes(): Routes {
		return this.#turns.routes;
	}

	// ── Startup and archive, run by TeamLifecycle ──────────────────────────

	/**
	 * Inserts the seed agents, gives every active agent a channel, archives agents and groups
	 * whose channels were deleted while the assistant was down, and dresses agents without a
	 * character in the background.
	 */
	start(): Promise<void> {
		return this.#lifecycle.start().then(() => {
			this.#turns.routes.warnUnknown();
			this.#turns.jobs.startSweeper();
			return this.#turns.replayMessages();
		});
	}

	/** What the team still writes that a shutdown must wait for. */
	busy(): string[] {
		return this.#turns.busy();
	}

	/** Take up room jobs left by another host since this one started. */
	sweepHelperJobs() {
		return this.#turns.jobs.sweep();
	}

	/** Ends the background work the team started. */
	stop(): void {
		this.#lifecycle.stop();
	}

	/** Starts an agent's or every group member's conversation over; call inside the channel's queue. */
	startFresh(channel: ChannelKey): Promise<void> {
		return this.#lifecycle.startFresh(channel);
	}

	/** A place deleted on its surface archives the agent or group that owned it. */
	placeRemoved(key: ChannelKey): Promise<void> {
		return this.#lifecycle.placeRemoved(key);
	}

	/** Archives an agent or group like a deleted place, keeping its places where nothing answers. */
	archive(caller: AgentTurnScope | undefined, name: string): Promise<string> {
		return this.#lifecycle.archive(caller, name);
	}

	/** Returns an archived agent or group to the active ones; see `AgentTeam.restore`. */
	restore(name: string): Promise<string> {
		return this.#lifecycle.restore(name);
	}

	/** Deletes an archived agent or group for good; see `AgentTeam.remove`. */
	remove(name: string, cleanup?: () => Promise<void>): Promise<string> {
		return this.#lifecycle.remove(name, cleanup);
	}

	// ── Turns, run by TeamTurns ────────────────────────────────────────────

	readonly taskConversation: OpenTaskConversation = (speaker, manager, id) =>
		openTaskConversation(this.#context, speaker, manager, id);

	/** The owner's message in an agent's channel; call inside its queue. `text` has the reference, `replyText` what they typed. */
	answerOwner(
		...args: Parameters<TeamTurns["answerOwner"]>
	): Promise<TurnResult> {
		return this.#turns.answerOwner(...args);
	}

	/**
	 * A schedule's or a report's turn in an agent's channel; call inside its queue. A report's
	 * turn is interactive: it may ask the owner on cards. `timeLimitMs` is a schedule's own limit.
	 */
	answerBackground(
		...args: Parameters<TeamTurns["answerBackground"]>
	): Promise<TurnResult> {
		return this.#turns.answerBackground(...args);
	}

	/** Ends the group channel's running round on Stop: the sessions to stop, or undefined when none runs. */
	readonly stopRound = (channel: ChannelKey) => this.#turns.stopRound(channel);
	/** One owner message in a group channel, answered by a round of members; call inside the queue. */
	answerGroup(...args: Parameters<TeamTurns["answerGroup"]>): Promise<void> {
		return this.#turns.answerGroup(...args);
	}

	/** Posts text under the caller's name in the channel of its turn. */
	postAs(caller: AgentTurnScope, text: string): Promise<void> {
		return this.#turns.postAs(caller, text);
	}

	/** The channel the scope's turns run in: the group's in a group round, otherwise its own. */
	turnChannel(scope: AgentTurnScope): ChannelKey {
		return this.#turns.turnChannel(scope);
	}

	/** The assistant's own notice, posted in the coordinator's channel under its name. */
	announce(text: string): Promise<void> {
		return this.#turns.announce(text);
	}

	message(...args: Parameters<TeamTurns["message"]>): string {
		return this.#turns.message(...args);
	}

	reach(...args: Parameters<TeamHelpers["reach"]>): Promise<void> {
		return this.#lifecycle.helpers.reach(...args);
	}

	// ── AgentOps ───────────────────────────────────────────────────────────

	async list(): Promise<string> {
		const sections = await Promise.all(
			this.#options.places.stored().map((provider) => provider.layoutText?.()),
		);
		return [
			teamListText(this.#options.store),
			...sections.filter((text) => text !== undefined),
		].join("\n\n");
	}

	get(name: string): string {
		const { store, models, skills } = this.#options;
		const agent = store.agent(name);
		if (!agent)
			throw new AgentError(`There is no agent "${name}"; see agent_list.`);
		return agentDetails(
			agent,
			models.defaults,
			skills?.describeCarried(agent.name),
			store.conversations.mark(agent.name, this.roomsOf(name)),
		);
	}

	// ── Editing, run by TeamEditing ────────────────────────────────────────

	/**
	 * Changes an agent's display name, prompt, model, or thinking level; `default` returns the
	 * model or thinking level to the assistant's. A model must be one the host runs.
	 */
	update(name: string, change: AgentChange, by?: string): Promise<string> {
		return this.#editing.update(name, change, by);
	}

	/** The changes of an agent's prompt, newest first. */
	async promptHistory(name: string, limit?: number): Promise<PromptVersion[]> {
		if (!this.#options.store.agent(name))
			throw new AgentError(`There is no agent "${name}".`);
		return this.#options.store.promptHistory(name, limit);
	}

	create(
		caller: AgentTurnScope,
		input: Parameters<TeamEditing["create"]>[1],
	): Promise<string> {
		return this.#editing.create(caller, input);
	}

	helperCreate(...args: Parameters<TeamEditing["createHelper"]>) {
		return this.#editing.createHelper(...args);
	}

	helperPreset(...args: Parameters<AgentOps["helperPreset"]>) {
		if (isTaskScope(args[0]))
			return this.#turns.taskHelpers.list(this.#context, ...args);
		return presetAction(this.#context, ...args);
	}

	builtInHelpers() {
		return builtInHelpers(this.#options);
	}

	helpersOn(): boolean {
		return helpersOf(this.#options.helpers) !== false;
	}

	/** An owner manages a knight's presets; see `HelperTeam.presets`. */
	readonly presets: HelperTeam["presets"] = (agent) =>
		ownerPresets(this.#context).list(agent);
	readonly usablePresets: HelperTeam["usablePresets"] = (agent) =>
		ownerPresets(this.#context).usable(agent);
	readonly savePreset: HelperTeam["savePreset"] = (...args) =>
		ownerPresets(this.#context).save(...args);
	readonly deletePreset: HelperTeam["deletePreset"] = (agent, name) =>
		ownerPresets(this.#context).delete(agent, name);
	readonly allPresets = () => allPresets(this.#context);
	readonly transferPreset: HelperTeam["transferPreset"] = (...args) =>
		transferPreset(this.#context, ...args);

	/** A knight archives its own temp knights; the pages that show the parent are told. */
	helperEnd(
		caller: AgentTurnScope,
		names: readonly string[] | "finished",
	): Promise<string> {
		return this.#lifecycle.helpers.end(caller, names);
	}

	helpersOf(parent: string): Agent[] {
		return this.#lifecycle.helpers.of(parent);
	}

	finishedHelpers(parents?: readonly string[]): Agent[] {
		return this.#lifecycle.helpers.finished(parents);
	}

	async archiveHelpers(
		names: readonly string[],
		by: string,
	): Promise<string[]> {
		const archived = await this.#lifecycle.helpers.archive(names);
		this.#options.logger.info({ by, archived }, "temp knights archived");
		return archived;
	}

	restoreHelpers(names: readonly string[]): Promise<string[]> {
		return this.#lifecycle.helpers.restore(names);
	}

	/** Archives the temp knights finished for longer than the host keeps them; runs hourly by itself. */
	sweepFinished(now?: Date): Promise<string[]> {
		return this.#lifecycle.helpers.sweepFinished(now);
	}

	onHelpersEnded(listener: Parameters<HelperTeam["onHelpersEnded"]>[0]): void {
		this.#lifecycle.helpers.onEnded(listener);
	}

	/** An owner creates an agent outside any agent turn; see `AgentTeam.createAgent`. */
	createAgent(
		by: Speaker,
		input: Parameters<TeamEditing["createFor"]>[1],
	): Promise<Agent> {
		return this.#editing.createFor(by, input);
	}

	/** Changes an agent's look; see `AgentTeam.dress`. */
	dress(name: string, input: CharacterInput): Promise<Agent> {
		return this.#looks.dress(name, input);
	}

	/** The agent tool that changes a look; see `AgentTeam.dress`. */
	avatar(name: string, look: CharacterInput): Promise<string> {
		return this.#looks.avatar(name, look);
	}

	/** @deprecated Use `dress`; removed in 1.0. Draws and stores a new picture. */
	redrawAvatar(name: string, mode: AvatarMode, text?: string): Promise<Agent> {
		return this.#looks.redrawAvatar(name, mode, text);
	}

	createGroup(
		input: Parameters<TeamEditing["createGroup"]>[0],
	): Promise<string> {
		return this.#editing.createGroup(input);
	}

	updateGroup(
		name: string,
		change: Parameters<TeamEditing["updateGroup"]>[1],
	): Promise<string> {
		return this.#editing.updateGroup(name, change);
	}

	/** The surface's side of `arrange` and `read`, which its own tools took over; refuses without one. */
	#formerChannelOps(): FormerChannelOps {
		const ops = this.#options.formerChannelOps?.();
		if (!ops) throw new AgentError(NO_CHANNELS);
		return ops;
	}

	/** @deprecated The surface that holds the channels contributes the tool; see `AgentOps.arrange`. Removed in 1.0. */
	async arrange(
		...args: Parameters<FormerChannelOps["arrange"]>
	): Promise<string> {
		return this.#formerChannelOps().arrange(...args);
	}

	/** @deprecated The surface that holds the channels contributes the tool; see `AgentOps.read`. Removed in 1.0. */
	async read(...args: Parameters<FormerChannelOps["read"]>): Promise<string> {
		return this.#formerChannelOps().read(...args);
	}
}
