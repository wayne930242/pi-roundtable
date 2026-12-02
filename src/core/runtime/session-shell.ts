import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { AgentSessions } from "../contract/runtime.ts";
import type { SessionContext } from "../domain/sessions.ts";
import type { ShellEnv } from "../shared/child-env.ts";
import { scratchBash } from "./session-helpers.ts";

/** Only a full-tools host's agent sessions expose a workspace. */
export function sessionWorkspace(
	cwd: string,
	agents: AgentSessions | undefined,
	chatOnly: boolean,
): Pick<SessionContext, "workspace"> {
	return agents && !chatOnly
		? {
				workspace: {
					workspace: cwd,
					...(agents.scratchDir ? { scratchDir: agents.scratchDir } : {}),
				},
			}
		: {};
}

/** Pi's bash under its own name, with the shell's environment and TMPDIR at the agents' scratch dir. */
export function sessionCustomTools(
	cwd: string,
	agents: AgentSessions | undefined,
	chatOnly: boolean,
	shellEnv: ShellEnv | undefined,
): ToolDefinition[] {
	return chatOnly ? [] : [scratchBash(cwd, agents?.scratchDir, shellEnv)];
}
