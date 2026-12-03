/**
 * The worker's opt-in shell: Pi's own coding tools inside the channel's container, with
 * user-level installs kept in the workspace. The container is the boundary, not the tools.
 */
import { mkdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { PiWorkerContent } from "./pi-content.ts";

/** Pi's built-in tools a shell turns on; grep and find are left out, as they fetch rg and fd at run time. */
export const SHELL_TOOLS = ["bash", "read", "edit", "write"] as const;
/** Runtimes named to the model when the image has them on PATH. */
const RUNTIMES = ["python3", "pip", "uv", "node", "npm", "bun"] as const;

export interface ShellMode {
	/** The container joined a network, so downloads and installs can reach the internet. */
	network: boolean;
}

type Env = Record<string, string | undefined>;

/** The host's choice, from the container's environment; undefined keeps the sealed tool set. */
export function shellMode(env: Env): ShellMode | undefined {
	if (env.SANDBOX_SHELL !== "1") return undefined;
	return { network: env.SANDBOX_NETWORK === "1" };
}

/** The tools every run may use before MCP: fixed by trusted content and the host's shell choice. */
export function workerToolNames(
	content: Pick<PiWorkerContent, "skillsDir" | "brokerTools" | "toolNames">,
	shell: boolean,
): string[] {
	return [
		"read_attachment",
		...(content.skillsDir ? ["read_skill"] : []),
		...(content.brokerTools ?? []).map((tool) => tool.name),
		...(content.toolNames ?? []),
		...(shell ? SHELL_TOOLS : []),
	];
}

/** What the worker declares in its ready handshake; `shell` only when one is running. */
export function readyCapabilities(shell: boolean): {
	privateTo: true;
	readerRecords: true;
	shell?: true;
} {
	return {
		privateTo: true,
		readerRecords: true,
		...(shell ? { shell: true as const } : {}),
	};
}

/** Where pip, uv, npm and bun put user-level installs and caches, all inside the workspace. */
function installEnvironment(workspace: string): Record<string, string> {
	const local = join(workspace, ".local");
	const cache = join(workspace, ".cache");
	return {
		PYTHONUSERBASE: local,
		// Debian's Python refuses pip outside a venv; pip falls back to the user site on a read-only root.
		PIP_BREAK_SYSTEM_PACKAGES: "1",
		npm_config_prefix: local,
		npm_config_cache: join(cache, "npm"),
		BUN_INSTALL: join(workspace, ".bun"),
		BUN_INSTALL_CACHE_DIR: join(cache, "bun"),
		UV_CACHE_DIR: join(cache, "uv"),
		UV_TOOL_DIR: join(local, "share", "uv", "tools"),
		UV_TOOL_BIN_DIR: join(local, "bin"),
		UV_PYTHON_INSTALL_DIR: join(local, "share", "uv", "python"),
		XDG_CACHE_HOME: cache,
		XDG_DATA_HOME: join(local, "share"),
	};
}

/**
 * Points installs at the workspace and puts their bin directories first on PATH, in `env`, which
 * Pi's bash tool passes to every command. Returns the system prompt block for the model.
 */
export function startShell(
	mode: ShellMode,
	workspace: string,
	env: Env,
	which: (name: string, path: string | undefined) => string | null = (
		name,
		path,
	) => Bun.which(name, { PATH: path ?? "" }),
): string {
	const bins = [
		join(workspace, ".local", "bin"),
		join(workspace, ".bun", "bin"),
	];
	for (const dir of [...bins, join(workspace, ".cache")])
		mkdirSync(dir, { recursive: true });
	Object.assign(env, installEnvironment(workspace));
	const rest = (env.PATH ?? "")
		.split(delimiter)
		.filter((entry) => entry && !bins.includes(entry));
	env.PATH = [...bins, ...rest].join(delimiter);
	return shellPrompt({
		workspace,
		attachments: join(workspace, "attachments"),
		network: mode.network,
		runtimes: RUNTIMES.filter((name) => which(name, env.PATH)),
	});
}

/** The model's instructions for the shell, accurate to this container's network and runtimes. */
export function shellPrompt(options: {
	workspace: string;
	attachments: string;
	network: boolean;
	runtimes: readonly string[];
}): string {
	const { workspace, attachments } = options;
	return [
		"## Shell",
		`You have bash, read, edit and write tools in an isolated Linux container that only this channel uses. It is not the host: there are no host files and no credentials in it, and nothing you run can reach them. Your working directory is ${workspace}.`,
		`- Files people attach are saved in ${attachments}, under the names listed under Attachments. Everything in ${workspace} stays across turns and restarts; everything elsewhere, /tmp included, is lost when the container restarts.`,
		"- To send files back, write or copy them into the directory in $SANDBOX_OUTBOX (a new one each turn); up to 10 files, 10 MiB each and 50 MiB in total, are attached to your reply; more fails the reply.",
		options.runtimes.length > 0
			? `- On PATH: ${options.runtimes.join(", ")}.`
			: "- No python or node runtime was found on PATH; check with `which` before relying on one.",
		"- Office and data files (xlsx, xls, docx, pptx, csv, pdf and the like), attached or downloaded, are yours to handle: open, analyse, convert or create them with bash and python or node scripts in the workspace. read_attachment reads only text, PDF and images, so never answer that you cannot read such a file before trying the shell. Install a missing library rather than giving up.",
		`- Installs are user-level and persist in ${workspace}: \`pip install <package>\` goes to the user site, \`uv venv\` and \`uv pip\` work in a venv you create there, and \`npm install -g\` and \`bun add -g\` put commands on PATH. For a script's node libraries, \`npm install\` in a project directory there. There is no root: no apt, no sudo, no system packages.`,
		options.network
			? "- The container reaches the public internet: you can download files and install packages."
			: "- The container has no network: downloads and installs fail, so work with what is installed.",
		`- Everyone in this channel shares ${workspace}: anything there, including other people's attachments and this conversation's history, is visible to all of them.`,
	].join("\n");
}
