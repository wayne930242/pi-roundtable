import type { AgentTurnScope } from "../domain/ports.ts";
import type { TurnSelection } from "../domain/sessions.ts";
import { SHELL_TOOLS } from "../modules/host-shell/shell-policy.ts";
import { isHelper, isTaskScope } from "./agent-rules.ts";
import {
	AGENT_TOOLS,
	HELPER_TOOLS,
	MESSAGE_AGENT_TOOL,
	taskTool,
	WITHHELD_FROM_HELPERS,
} from "./agent-tools.ts";
import { agentToolScope, type ToolDirectory } from "./task-tool-scope.ts";
import type { AgentTeamOptions } from "./team-options.ts";

/** The tools every agent turn runs with: the plugins', plus the shell and agent tools. */
export function teamSelection(
	options: Pick<
		AgentTeamOptions,
		| "pluginSelection"
		| "pluginTools"
		| "pluginWithheldFromHelpers"
		| "agentTools"
		| "helpers"
	> & { store?: ToolDirectory },
	scope?: AgentTurnScope,
	coordinator: () => string | undefined = () => undefined,
): TurnSelection {
	// No claim or room: a single-use helper cannot acquire plugin tools, even through groups.
	if (scope && isTaskScope(scope) && !scope.task) {
		const withheld = options.pluginWithheldFromHelpers?.() ?? [];
		return {
			id: "agent",
			groups: [],
			tools:
				options.agentTools === "chat-only"
					? []
					: SHELL_TOOLS.filter((t) => !withheld.includes(t)),
		};
	}
	const { taskGroup, fixedEntry } =
		(options.store && agentToolScope(scope, options.store, coordinator)) ?? {};
	const plugged =
		fixedEntry === undefined
			? options.pluginSelection()
			: options.pluginSelection(fixedEntry);
	// A temp knight cannot make knights, groups or schedules, nor archive anything: the tools are
	// not offered to its turns, which stops a chain of them multiplying.
	const helper =
		scope !== undefined && isHelper(options.store?.agent(scope.name));
	const kept = (tool: string): boolean =>
		(!scope?.task || taskTool(tool)) &&
		!(
			helper &&
			(WITHHELD_FROM_HELPERS.includes(tool) ||
				options.pluginWithheldFromHelpers?.().includes(tool))
		) &&
		!(
			(options.helpers === false || scope?.group) &&
			(HELPER_TOOLS as readonly string[]).includes(tool)
		);
	return {
		id: "agent",
		tools: [
			...new Set(
				[
					...plugged.tools,
					// A chat-only host's agents carry no shell and no file tools.
					...(options.agentTools === "chat-only" ? [] : SHELL_TOOLS),
					// Neither group seats nor task claims have a place for an agent-message follow-up.
					...AGENT_TOOLS.filter(
						(tool) =>
							!((scope?.group || scope?.task) && tool === MESSAGE_AGENT_TOOL),
					),
					...(options.pluginTools?.() ?? []),
				].filter(kept),
			),
		],
		groups: taskGroup ? [...plugged.groups, taskGroup] : plugged.groups,
	};
}
