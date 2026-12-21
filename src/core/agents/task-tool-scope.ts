import type {
	AgentTurnScope,
	ChannelKey,
	TurnSelection,
} from "../domain/sessions.ts";
import { TASK_TOOL_GROUP } from "../domain/task-channel.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { AgentDirectory } from "../plugin-api/services.ts";
import { isHelper } from "./agent-rules.ts";

export const BOOK_TOOL_GROUP = "roundtable:task-book";
export const ENTRY_TOOL_GROUP = "roundtable:task-intake";
export type TaskToolGroup =
	| typeof BOOK_TOOL_GROUP
	| typeof TASK_TOOL_GROUP
	| typeof ENTRY_TOOL_GROUP;

export type ToolDirectory = Pick<
	AgentDirectory,
	"agent" | "placeOwner" | "isFixedEntry"
>;

/** Derive both facts from the same live seat, before reading any plugin's tool names. */
export function agentToolScope(
	scope: AgentTurnScope | undefined,
	directory: ToolDirectory,
	coordinator: () => string | undefined,
): { taskGroup: TaskToolGroup; fixedEntry?: string } | undefined {
	if (!scope || scope.group !== undefined || scope.session !== scope.home)
		return undefined;
	const agent = directory.agent(scope.name);
	if (
		agent?.status !== "active" ||
		agent.name !== scope.name ||
		isHelper(agent)
	)
		return undefined;
	if (scope.task !== undefined) {
		return scope.task?.taskId &&
			scope.task.conversationId &&
			scope.home === `agenttask:${scope.task.conversationId}`
			? { taskGroup: TASK_TOOL_GROUP }
			: undefined;
	}
	const owner = directory.placeOwner?.(scope.home);
	if (owner?.kind !== "agent" || owner.name !== scope.name) return undefined;
	const manages = scope.name === coordinator();
	if (directory.isFixedEntry?.(scope.name))
		return {
			taskGroup: manages ? BOOK_TOOL_GROUP : ENTRY_TOOL_GROUP,
			fixedEntry: agent.name,
		};
	return manages ? { taskGroup: BOOK_TOOL_GROUP } : undefined;
}

/** Registration and selection agree on the room. The ledger checks the live grant on each call. */
export function taskToolGroup(
	scope: AgentTurnScope | undefined,
	directory: ToolDirectory,
	coordinator: () => string | undefined,
): TaskToolGroup | undefined {
	return agentToolScope(scope, directory, coordinator)?.taskGroup;
}

/** A task may start from its handoff. Forwarding a message into the main room is not direct speech. */
export function allowsTaskTools(
	group: TaskToolGroup,
	speaker: Speaker | undefined,
	byMessage: boolean | undefined,
	provenance: "handoff" | undefined,
): boolean {
	return (
		!!speaker?.principalId &&
		speaker.principalId !== SYSTEM_PRINCIPAL &&
		speaker.tier === "owner" &&
		(provenance === "handoff" ? group === TASK_TOOL_GROUP : byMessage === true)
	);
}

export function forTaskToolTurn(
	selection: TurnSelection,
	scope: AgentTurnScope,
	channel: ChannelKey,
	{ speaker, provenance }: { speaker: Speaker; provenance?: "handoff" },
	byMessage: boolean | undefined,
): TurnSelection {
	const groups = selection.groups.filter(
		(group) =>
			(group !== BOOK_TOOL_GROUP &&
				group !== TASK_TOOL_GROUP &&
				group !== ENTRY_TOOL_GROUP) ||
			(channel === scope.home &&
				allowsTaskTools(group, speaker, byMessage, provenance)),
	);
	return { ...selection, groups };
}
