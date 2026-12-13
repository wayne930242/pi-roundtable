import {
	planOrder,
	type SessionPlan,
	type ToolSelection,
} from "../domain/sessions.ts";
import type { Logger } from "../kernel/log.ts";
import { refuseHostOnlyTools } from "../runner/runner-tools.ts";
import { ATTACH_FILE_TOOL } from "../shared/attach-file-tool.ts";
import { GENERATE_IMAGE_TOOL } from "../shared/generate-image-tool.ts";
import { refuseShellTools } from "./chat-only.ts";
import { ASK_USER_TOOL } from "./extensions/ask-user.ts";
import { COMPACT_TOOL } from "./extensions/self-compact-guard.ts";
import { currentToolNames } from "./tool-tiers.ts";

/**
 * A chat-only host refuses shell and file tools before resolving the session's plan, except for a
 * session the runner serves (`runnerServed`), whose shell and file tools run in the runner; such a
 * session refuses Pi's tools the runner does not run, on any host.
 */
export function toolsFor(
	selection: ToolSelection,
	source: { readonly chatOnly: boolean; readonly plan: SessionPlan },
	logger: Logger,
	selectedImages: boolean,
	runnerServed = false,
	hasWorkspace = runnerServed,
): string[] {
	if (source.chatOnly && !runnerServed)
		refuseShellTools(selection.tools, "a tool selection");
	if (runnerServed) refuseHostOnlyTools(selection.tools, "a tool selection");
	const groups = planOrder(source.plan).flatMap(
		(tool) => tool.snapshot().groups ?? [],
	);
	return [
		...currentToolNames(selection.tools, logger),
		COMPACT_TOOL,
		ASK_USER_TOOL,
		// Registered only by a session with a workspace.
		...(hasWorkspace && !selection.tools.includes(ATTACH_FILE_TOOL)
			? [ATTACH_FILE_TOOL]
			: []),
		// Registered only with an image provider.
		...(!selectedImages && !selection.tools.includes(GENERATE_IMAGE_TOOL)
			? [GENERATE_IMAGE_TOOL]
			: []),
		...groups
			.filter((group) => selection.groups.includes(group.name))
			.flatMap((group) => group.tools)
			.filter((tool) => !selectedImages || tool !== GENERATE_IMAGE_TOOL),
	];
}

/** A task excludes the given names and never asks. Resolve its selection after checking aliases. */
export function taskTools(
	selected: () => string[],
	exclude: readonly string[],
	logger: Logger,
): string[] {
	const excluded = new Set([
		...currentToolNames(exclude, logger),
		ASK_USER_TOOL,
	]);
	return selected().filter((name) => !excluded.has(name));
}

/** Startup checks the plugins', core's and session tools' required names. */
export function requiredTools(
	pluginTools: readonly string[],
	plan: SessionPlan,
	logger: Logger,
): string[] {
	return currentToolNames(
		[
			...pluginTools,
			COMPACT_TOOL,
			ASK_USER_TOOL,
			...planOrder(plan).flatMap((tool) => tool.snapshot().requiredTools ?? []),
		],
		logger,
	);
}
