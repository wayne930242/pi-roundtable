import { shellHoldRuleFor } from "../modules/host-shell/shell-policy.ts";
import type {
	HoldContext,
	HoldDescription,
	HoldRule,
} from "../plugin-api/holds.ts";
import type { RunnerWorkspace } from "./settings.ts";

/** The name of the core's hold rule for the runner's shell and file tools. */
export const RUNNER_SHELL_RULE = "runner-shell";

const OWN = `${RUNNER_SHELL_RULE}.`;

/**
 * The shell rule's class a runner-shell class stands for (`runner-shell.rm` for `shell.rm`), so
 * yolo mode judges it as it judges the host's; undefined for any other id.
 */
export function shellClassOf(id: string): string | undefined {
	return id.startsWith(OWN) ? `shell.${id.slice(OWN.length)}` : undefined;
}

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
 * dir as the scratch roots: a destructive command, or a write outside them, waits. A call a
 * speaker below the owner raised is on a card that is theirs alone (`approval: "speaker"`), so in
 * a room of several people only whoever asked for the command approves it, and yolo mode never
 * does. An owner's is on the card a host shell hold has, which any owner may answer, and yolo
 * mode decides it as it decides the host's. Its classes are the shell rule's under its own name
 * (`runner-shell.rm`), which yolo judges as the shell class (`shellClassOf`). A host's own shell
 * rules still see the call.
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
	describeInTurn: (tool, input, context, turn): HoldDescription | undefined => {
		const text = runnerShellRule.describe(tool, input, context);
		if (text === undefined) return undefined;
		return turn.speaker?.tier === "owner"
			? { text }
			: { text, approval: "speaker" };
	},
});
