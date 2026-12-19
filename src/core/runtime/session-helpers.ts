import {
	type AgentSession,
	createBashToolDefinition,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { ImageDrawer } from "../contract/providers.ts";
import { type ShellEnv, shellChildEnv } from "../shared/child-env.ts";
import { generateImageExtension } from "../shared/generate-image-tool.ts";
import type { WorkspaceRoots } from "../shared/workspace-files.ts";
import type { CoreExtensions } from "./runtime-types.ts";

/** Waits for the tools the session tools register late, such as pi-mcp-adapter's after its eager connection. */
export async function awaitTools(
	session: AgentSession,
	expected: readonly string[],
	timeout?: number,
): Promise<void> {
	const deadline = Date.now() + (timeout ?? 30_000);
	while (Date.now() < deadline) {
		const registered = new Set(session.getAllTools().map((tool) => tool.name));
		if (expected.every((name) => registered.has(name))) return;
		await Bun.sleep(250);
	}
}

/** `generate_image` for a session of a host with an image provider; nothing without one. */
export function imageTools(
	images: ImageDrawer | undefined,
	roots: WorkspaceRoots,
): Pick<CoreExtensions, "generateImage"> {
	return images ? { generateImage: generateImageExtension(images, roots) } : {};
}

/**
 * Pi's bash tool with the host's environment cut to `SHELL_ENV_NAMES` and `shellEnv` (see `shellChildEnv`), and TMPDIR
 * set to `scratchDir` when there is one, so tools that read TMPDIR and GNU `mktemp` write there
 * (BSD `mktemp` needs `-p "$TMPDIR"`).
 */
export function scratchBash(
	cwd: string,
	scratchDir: string | undefined,
	shellEnv: ShellEnv = {},
): ToolDefinition {
	// SAFETY: Pi's bash definition is a ToolDefinition typed by its own parameter schema, which the session takes as any custom tool.
	return createBashToolDefinition(cwd, {
		spawnHook: (context) => ({
			...context,
			env: {
				...shellChildEnv(context.env, shellEnv),
				...(scratchDir === undefined ? {} : { TMPDIR: scratchDir }),
			},
		}),
	}) as unknown as ToolDefinition;
}
