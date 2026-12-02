import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { SHELL_TOOLS } from "../modules/host-shell/shell-policy.ts";
import type { RunnerBinding } from "./runner-tools.ts";

const SHELL: readonly string[] = SHELL_TOOLS;

/** What a session the runner serves is told about where its tools run. */
export function runnerPromptLine(binding: RunnerBinding): string {
	const { workspace, scratchDir, settings } = binding;
	const seconds = Math.round(settings.commandTimeoutMs / 1000);
	return `Your bash, read, edit and write tools run in an isolated container, not on the host. Your workspace there is ${workspace}, and whoever else speaks with you sees its files; temporary files go in ${scratchDir}. The container has no network, so nothing can be downloaded or installed; use the tools it has. A command stops after ${seconds} seconds, and anything it started in the background ends with it. Files are kept ${settings.keepDays} days after the conversation was last used.`;
}

/**
 * Tells a session the runner serves where its files are: before each run the prompt's working
 * directory becomes its workspace in the runner, where `attach_file` paths resolve too, and a run
 * that offers a shell or file tool also gets the line above, after the persona and the surface's
 * formatting guidance.
 */
export function runnerPromptExtension(
	binding: RunnerBinding,
	/** The run's tools, as the active-tools extension pins them. */
	currentTools: () => readonly string[],
): ExtensionFactory {
	const line = runnerPromptLine(binding);
	return (pi) => {
		pi.on("before_agent_start", (event) => {
			const options = event.systemPromptOptions;
			options.cwd = binding.workspace;
			if (!currentTools().some((tool) => SHELL.includes(tool))) return;
			options.appendSystemPrompt = options.appendSystemPrompt
				? `${options.appendSystemPrompt}\n\n${line}`
				: line;
		});
	};
}
