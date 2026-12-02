import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { AgentSessions } from "../contract/runtime.ts";
import type { SessionContext } from "../domain/sessions.ts";
import { runnerRoots } from "../runner/runner-session.ts";
import { type RunnerBinding, runnerTools } from "../runner/runner-tools.ts";
import type { ShellEnv } from "../shared/child-env.ts";
import { scratchBash } from "./session-helpers.ts";

/**
 * Only a full-tools host's agent sessions expose a workspace on the host; a session the runner
 * serves has its workspace in the runner, reached through the runner alone.
 */
export function sessionWorkspace(
	cwd: string,
	agents: AgentSessions | undefined,
	chatOnly: boolean,
	runner?: RunnerBinding,
): Pick<SessionContext, "workspace"> {
	if (runner) return { workspace: runnerRoots(runner) };
	return agents && !chatOnly
		? {
				workspace: {
					workspace: cwd,
					...(agents.scratchDir ? { scratchDir: agents.scratchDir } : {}),
				},
			}
		: {};
}

/**
 * Pi's bash under its own name, with the shell's environment and TMPDIR at the agents' scratch dir;
 * for a session the runner serves, `bash`, `read`, `edit` and `write` that run in the runner.
 */
export function sessionCustomTools(
	cwd: string,
	agents: AgentSessions | undefined,
	chatOnly: boolean,
	shellEnv: ShellEnv | undefined,
	runner?: RunnerBinding,
): ToolDefinition[] {
	if (runner) return runnerTools(runner);
	return chatOnly ? [] : [scratchBash(cwd, agents?.scratchDir, shellEnv)];
}
