import { shellHoldRuleFor } from "../modules/host-shell/shell-policy.ts";
import type {
	HoldContext,
	HoldDescription,
	HoldRule,
} from "../plugin-api/holds.ts";
import type { RunnerWorkspace } from "./settings.ts";

/** The name of the core's hold rule for the runner's shell and file tools. */
export const RUNNER_SHELL_RULE = "runner-shell";

const HOST = " on the host";

/** The shell rule's sentence with the call placed in the runner: its last "on the host" is where. */
function inTheRunner(action: string): string {
	const at = action.lastIndexOf(HOST);
	return at < 0
		? action
		: `${action.slice(0, at)} in the runner${action.slice(at + HOST.length)}`;
}

/** The hold context of a session the runner serves: its workspace and scratch dir there. */
export function runnerHoldContext(place: RunnerWorkspace): HoldContext {
	return {
		workspace: place.workspace,
		scratchDir: place.scratchDir,
		runner: true,
	};
}

const shell = shellHoldRuleFor();

/**
 * Judges the calls of a session the runner serves (`HoldContext.runner`) as the shell rule
 * (`shellHoldRuleFor()`) judges an agent's on the host, with the runner's workspace and scratch
 * dir as the scratch roots: a destructive command, or a write outside them, waits. The card is the
 * speaker's alone (`approval: "speaker"`), so in a room of several people only whoever asked for
 * the command approves it. Its classes are the shell rule's under its own name
 * (`runner-shell.rm`). A host's own shell rules still see the call.
 */
export const runnerShellRule: Readonly<HoldRule> = Object.freeze<HoldRule>({
	name: RUNNER_SHELL_RULE,
	describe: (tool, input, context) => {
		if (context.runner !== true || context.workspace === undefined)
			return undefined;
		const action = shell.describe(tool, input, context);
		return action === undefined ? undefined : inTheRunner(action);
	},
	holdClasses: (tool, input, context) => {
		if (context.runner !== true || context.workspace === undefined)
			return undefined;
		return shell
			.holdClasses?.(tool, input, context)
			?.map((id) => id.replace(/^shell\./, `${RUNNER_SHELL_RULE}.`));
	},
	describeInTurn: (tool, input, context): HoldDescription | undefined => {
		const text = runnerShellRule.describe(tool, input, context);
		return text === undefined ? undefined : { text, approval: "speaker" };
	},
});
