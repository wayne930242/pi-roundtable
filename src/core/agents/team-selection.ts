import type { AgentTurnScope } from "../domain/ports.ts";
import type { TurnSelection } from "../domain/sessions.ts";
import { SHELL_TOOLS } from "../modules/host-shell/shell-policy.ts";
import { isHelper } from "./agent-rules.ts";
import {
	AGENT_TOOLS,
	CREATE_AGENT_TOOL,
	HELPER_TOOLS,
	MESSAGE_AGENT_TOOL,
	WITHHELD_FROM_HELPERS,
} from "./agent-tools.ts";
import { taskToolGroup } from "./task-tool-scope.ts";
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
	> & { store?: Pick<AgentTeamOptions["store"], "agent" | "placeOwner"> },
	scope?: AgentTurnScope,
	coordinator: () => string | undefined = () => undefined,
): TurnSelection {
	const plugged = options.pluginSelection();
	const taskGroup =
		options.store && taskToolGroup(scope, options.store, coordinator);
	// A temp knight cannot make knights, groups or schedules, nor archive anything: the tools are
	// not offered to its turns, which stops a chain of them multiplying.
	const helper =
		scope !== undefined && isHelper(options.store?.agent(scope.name));
	const kept = (tool: string): boolean =>
		!(scope?.task && tool === CREATE_AGENT_TOOL) &&
		!(
			helper &&
			(WITHHELD_FROM_HELPERS.includes(tool) ||
				options.pluginWithheldFromHelpers?.().includes(tool))
		) &&
		!(
			(options.helpers === false || scope?.group || scope?.task) &&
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
