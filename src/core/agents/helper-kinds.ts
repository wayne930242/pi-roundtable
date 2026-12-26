import { AgentError } from "../domain/errors.ts";
import type { AgentTurnScope } from "../domain/ports.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { HelperJob, HelperKind } from "../plugin-api/helper-kind.ts";
import { ToolRefusal } from "../plugin-api/tool-turn.ts";
import type { Agent } from "./agent-rules.ts";
import type { HelperFields } from "./helper-preset-ops.ts";
import type { AgentTeamOptions, TeamContext } from "./team-options.ts";

export function helperKinds(options: AgentTeamOptions) {
	return options.helpers === false ? [] : (options.helperKinds?.() ?? []);
}

export function builtInHelpers(options: AgentTeamOptions) {
	return helperKinds(options).map(({ name, displayName, about }) => ({
		name,
		displayName,
		about,
	}));
}

export function kindNamed(ctx: TeamContext, name: string | undefined) {
	return name
		? helperKinds(ctx.options).find((kind) => kind.name === name)
		: undefined;
}

export function helperTurn(
	ctx: TeamContext,
	caller: AgentTurnScope,
	speaker: Speaker,
): Parameters<HelperKind["admits"]>[0] {
	const provenance = ctx.turns.helperProvenance(caller);
	return {
		via: caller.task ? "task" : "room",
		speaker: { ...speaker },
		...(provenance ? { provenance } : {}),
	};
}

export function kindLine(kind: HelperKind) {
	return `${kind.name} [built in]: "${kind.displayName}": ${kind.about}`;
}

export function checkKindInput(name: string, input: object) {
	if (Object.keys(input).some((key) => !["preset", "task", "on"].includes(key)))
		throw new AgentError(`${name} is built in: give only task and on.`);
}

/** Resolve a bare built-in before looking up any stored preset, even when this turn cannot use it. */
export function dispatch(
	ctx: TeamContext,
	caller: AgentTurnScope,
	parent: Agent,
	speaker: Speaker,
	input: HelperFields & { task: string },
) {
	const kind = kindNamed(ctx, input.preset);
	if (!kind) {
		if (input.on !== undefined)
			throw new AgentError("Give on only for a built-in helper.");
		return;
	}
	const turn = helperTurn(ctx, caller, speaker);
	if (caller.group || !kind.admits(turn))
		throw new AgentError("That helper is unavailable in this turn.");
	checkKindInput(kind.name, input);
	if (!input.task?.trim() || input.task.length > 4000)
		throw new AgentError("Give a task of 1 to 4000 characters.");
	if (
		input.on !== undefined &&
		(typeof input.on !== "string" || input.on.length > 200)
	)
		throw new AgentError("Give on as a string of at most 200 characters.");
	const job: HelperJob = {
		...turn,
		id: crypto.randomUUID(),
		knight: { name: parent.name, displayName: parent.displayName },
		task: input.task,
		...(input.on !== undefined ? { on: input.on } : {}),
	};
	return { kind, job };
}

export async function startKind(kind: HelperKind, job: HelperJob) {
	try {
		return await kind.start(job);
	} catch (error) {
		if (error instanceof ToolRefusal) throw new AgentError(error.message);
		throw error;
	}
}
