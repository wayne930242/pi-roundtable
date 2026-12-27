import {
	type CharacterInput,
	type CharacterSpec,
	suggestCharacter,
} from "../../characters/index.ts";
import { AgentError } from "../domain/errors.ts";
import { THINKING_LEVELS, type ThinkingLevel } from "../domain/models.ts";
import type { AgentTurnScope } from "../domain/sessions.ts";
import { isTaskChannel } from "../domain/task-channel.ts";

export const MAX_PROMPT_CHARS = 4_000;
export const MAX_AVATAR_PROMPT_CHARS = 1_000;
export const MIN_GROUP_MEMBERS = 2;
export const MAX_GROUP_MEMBERS = 8;

export type AgentStatus = "active" | "archived";

/** Dropping the task metadata must not turn a reserved session into a room. */
export function isTaskScope(scope: AgentTurnScope): boolean {
	return (
		!!scope.task || isTaskChannel(scope.session) || isTaskChannel(scope.home)
	);
}

/** One agent of the agent server. `name` never changes; `displayName` is what Discord shows. */
export interface Agent {
	name: string;
	/** When the store created this knight. A name can be reused after deletion. */
	createdAt?: Date;
	displayName: string;
	prompt: string;
	avatarPrompt: string;
	/** What the agent looks like; absent only on a row read before the team assigned one. */
	character?: CharacterSpec;
	/** The rendered picture's content hash, when one exists. */
	avatarHash?: string;
	/**
	 * @deprecated Its Discord channel only; read `AgentTeam.placesOf`, which names its place on every
	 * surface. Removed in 1.0. A seed agent has none until one is created.
	 */
	channelId?: string;
	/** `<provider>/<id>`; unset follows the assistant's model. */
	model?: string;
	/** Unset follows the assistant's thinking level. */
	thinking?: ThinkingLevel;
	status: AgentStatus;
	/** The knight that made this one as a temp knight; absent for a permanent knight. */
	parent?: string;
	/** A temp knight's moment of going quiet; absent while it works and for a permanent knight. */
	finishedAt?: Date;
	/** The conversation (channel key) a temp knight was made from; only it and the owners may message the temp knight. */
	origin?: string;
	/** The preset a temp knight was made from, by name; absent when it was made without one. */
	preset?: string;
}

/** Whether the agent is a temp knight: one a knight made to do a task, which has a parent. */
export const isHelper = (agent: Pick<Agent, "parent"> | undefined): boolean =>
	agent?.parent !== undefined;

/**
 * Whether `sender`, writing from `from` in a run `speaker` started, may message `target`: a temp
 * knight answers only its knight in the conversation that made it, and the owners.
 */
export const answersTo = (
	target: Pick<Agent, "parent" | "origin">,
	sender: string,
	from: string,
	speaker: { tier: string },
): boolean =>
	target.parent === undefined ||
	speaker.tier === "owner" ||
	(sender === target.parent && target.origin === from);

/**
 * The surface a temp knight was made on, such as "discord" or the web app's, read off its origin;
 * undefined for a permanent knight and for a temp knight made before the origin was kept. A temp
 * knight lives on that surface; its place on another is made only when someone uses it there.
 */
export const helperSurface = (
	agent: Pick<Agent, "parent" | "origin"> | undefined,
): string | undefined => {
	const origin = agent?.parent === undefined ? undefined : agent.origin;
	const colon = origin?.indexOf(":") ?? -1;
	return origin && colon > 0 ? origin.slice(0, colon) : undefined;
};

export interface AgentGroup {
	name: string;
	displayName: string;
	/**
	 * @deprecated Its Discord channel only; read `AgentTeam.placesOf`, which names its place on
	 * every surface. Removed in 1.0. Absent in a team without Discord, whose groups live in rooms only.
	 */
	channelId?: string;
	/** Agent names in the group's order. */
	members: string[];
	host: string;
	status: AgentStatus;
}

export interface AgentSeed {
	name: string;
	/** An intake room with its own prompt, not a new task or to-do destination.
	 * Marking any seed also makes the coordinator a fixed entry, with its existing management rights. */
	fixedEntry?: boolean;
	displayName: string;
	prompt: string;
	/** The agent's look, resolved over the class preset; without one the team suggests it from the role. */
	character?: CharacterInput;
	/** @deprecated Agents are composed characters; this is ignored and removed in 1.0. */
	avatarPrompt?: string;
	/** @deprecated The seed's Discord channel only; removed in 1.0. */
	channelId?: string;
}

export interface GroupMessage {
	id: number;
	/** `owner` or an agent name. */
	author: string;
	authorName: string;
	text: string;
	at: Date;
}

export interface Backlog {
	messages: GroupMessage[];
	/** Waiting messages older than the ones carried. */
	skipped: number;
	/** The newest waiting id, which the cursor moves to once they are delivered. */
	lastId: number | undefined;
}

const RESERVED = /discord|clyde/i;

export function checkAgentName(name: string): void {
	if (!/^[a-z0-9-]{1,32}$/.test(name) || RESERVED.test(name))
		throw new AgentError(
			`"${name}" is not a usable name: use 1 to 32 lowercase letters, digits, and dashes, without "discord" or "clyde".`,
		);
}

export function checkDisplayName(displayName: string): void {
	const length = [...displayName.trim()].length;
	if (length < 1 || length > 32 || RESERVED.test(displayName))
		throw new AgentError(
			`"${displayName}" is not a usable display name: use 1 to 32 characters, without "discord" or "clyde".`,
		);
}

export function checkPrompt(prompt: string): void {
	if (!prompt.trim() || prompt.length > MAX_PROMPT_CHARS)
		throw new AgentError(
			`A prompt must have 1 to ${MAX_PROMPT_CHARS} characters; this one has ${prompt.length}.`,
		);
}

export function checkModelRef(model: string): void {
	if (!/^[\w.-]+\/[\w.:/-]+$/.test(model))
		throw new AgentError(
			`"${model}" is not a model: write it as <provider>/<model>, such as openai-codex/gpt-6-sol.`,
		);
}

export function checkThinking(level: string): asserts level is ThinkingLevel {
	if (!THINKING_LEVELS.includes(level as ThinkingLevel))
		throw new AgentError(
			`"${level}" is not a thinking level; use one of ${THINKING_LEVELS.join(", ")}.`,
		);
}

export function checkAvatarPrompt(prompt: string): void {
	if (!prompt.trim() || prompt.length > MAX_AVATAR_PROMPT_CHARS)
		throw new AgentError(
			`An avatar prompt must have 1 to ${MAX_AVATAR_PROMPT_CHARS} characters; this one has ${prompt.length}.`,
		);
}

/** An agent's look: the one it was dressed in, otherwise the one its role suggests. */
export function characterOf(
	agent: Pick<Agent, "name" | "displayName" | "prompt" | "character">,
): CharacterSpec {
	return agent.character ?? suggestCharacter(agent);
}

/**
 * An input read over a base look. A new class alone keeps the base's colors, since the agent's
 * colors are its own, and a class keeps the base's skin and build unless the input names them, so
 * two agents of one class still differ.
 */
export function overBase(
	input: CharacterInput,
	base: CharacterSpec,
): CharacterInput {
	if (input === null || typeof input !== "object" || input.class === undefined)
		return input;
	return {
		skin: base.skin,
		build: base.build,
		...(input.palette === undefined && input.colors === undefined
			? { colors: base.colors }
			: {}),
		...input,
	};
}
