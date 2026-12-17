import { AgentError } from "../domain/errors.ts";
import type { AgentTurnScope } from "../domain/ports.ts";
import { agentSystemPrompt, placeOf } from "./agent-prompt.ts";
import type { Agent } from "./agent-store.ts";
import { ownersOnlyConversation, runnerHomeOf } from "./helper-workspace.ts";
import { coordinatorOf } from "./team-keys.ts";
import type { AgentTeamOptions } from "./team-options.ts";
import type { TeamTurns } from "./team-turns.ts";

/**
 * The system prompt addition of an agent session, read before each of its runs: the base every
 * agent turn starts with, then what the plugins' prompt sections add. `images` is whether the
 * agent can generate pictures.
 */
export function teamSystemPrompt(
	options: AgentTeamOptions,
	turns: Pick<TeamTurns, "speakerOf" | "turnChannel"> &
		Partial<Pick<TeamTurns, "taskHelpers" | "isFollowup">>,
	images: boolean,
	scope: AgentTurnScope,
): string {
	const {
		store,
		workDir,
		sharedPrompt,
		guestPrompt,
		owner,
		shellUser,
		scratchDir,
		agentTools,
		runner,
		surfaces,
		places,
	} = options;
	if (scope.session === scope.name && scope.home === scope.session) {
		const child = turns.taskHelpers?.child(scope.session);
		if (child) return child.prompt;
	}
	const agent = store.agent(scope.name);
	if (!agent) throw new AgentError(`no agent ${scope.name}`);
	const shared =
		typeof sharedPrompt === "function" ? sharedPrompt() : sharedPrompt;
	const guest = typeof guestPrompt === "function" ? guestPrompt() : guestPrompt;
	const group = scope.group ? store.group(scope.group) : undefined;
	const coordinator = coordinatorOf(store, places, options);
	const speaker = turns.speakerOf(scope);
	// A conversation only the owners reach keeps the host's shell on a host with a runner.
	const inRunner =
		runner && !ownersOnlyConversation(store, places, surfaces, scope);
	// A temp knight that shares its parent's workspace in the runner is told whose files it sees.
	const parent = agent.parent ? store.agent(agent.parent) : undefined;
	const shares =
		inRunner && parent && runnerHomeOf(store, places, scope) !== scope.home;
	const base = agentSystemPrompt({
		agent,
		...(speaker ? { speaker } : {}),
		...(coordinator ? { coordinator } : {}),
		shared,
		...(guest ? { guestShared: guest } : {}),
		workDir,
		owner,
		shellUser,
		...(scratchDir ? { scratchDir } : {}),
		images,
		...(agent.parent ? { parent } : {}),
		...(shares ? { runnerWith: parent.displayName } : {}),
		helpers: options.helpers !== false,
		...(scope.task ? { taskConversation: true } : {}),
		...(agentTools ? { agentTools } : {}),
		...(inRunner ? { runner } : {}),
		...placeOf(turns.turnChannel(scope), surfaces, places.surfaces()),
		...(group
			? {
					group: {
						group,
						members: group.members
							.map((m) => store.agent(m))
							.filter((m): m is Agent => m !== undefined),
					},
				}
			: {}),
	});
	const added = (options.promptSections?.() ?? []).flatMap(
		(section) =>
			section.build({
				agent: { name: agent.name, displayName: agent.displayName },
				speaker,
				scope,
			}) ?? [],
	);
	if (turns.isFollowup?.(scope))
		added.push(
			"Follow-up on this closing. Explain the existing evidence only; do not rerun the work.",
		);
	return [base, ...added.filter((text) => text.trim() !== "")].join("\n\n");
}
