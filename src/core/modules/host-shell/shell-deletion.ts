import { resolve } from "node:path";
import { expand, type LineState, realPath, under } from "./shell-paths.ts";
import type { Held } from "./shell-programs.ts";

/** A recursive removal can name the root itself, an ancestor, or all children of either.
 * A pattern with a suffix (`*.log`) and a scratch or build subtree are not the workspace. */
function coversWorkspace(word: string, state: LineState): boolean {
	const vars = new Map(state.vars);
	vars.set("PWD", state.cwd);
	const expanded = expand(word.replace(/\{(?:\*,\.\*|\.\*,\*)\}$/, "*"), {
		...state,
		vars,
	});
	if (!expanded) return false;
	const target = expanded.replace(/\/+$/, "") || "/";
	const root = target.replace(/(?:^|\/)\*+$/, (glob) =>
		glob.startsWith("/") ? "/" : ".",
	);
	if (/[*?[]/.test(root) || (!root.startsWith("/") && state.cwd === undefined))
		return false;
	const path = resolve(state.cwd ?? "/", root);
	return (
		under(state.workspace, path) ||
		under(realPath(state.workspace), realPath(path))
	);
}

function recursiveRemoval(
	args: string[],
	operand: (arg: string) => boolean,
): boolean {
	let recursive = false;
	let covers = false;
	let flags = true;
	for (const arg of args) {
		if (flags && arg === "--") flags = false;
		else if (flags && arg.startsWith("-")) {
			if (arg === "--help" || arg === "--version") return false;
			if (arg === "--recursive" || /^-[a-zA-Z]*[rR]/.test(arg))
				recursive = true;
		} else if (operand(arg)) covers = true;
	}
	return recursive && covers;
}

/** Only an unfiltered traversal erases a whole workspace. A bounded traversal can still
 * remove each top-level directory recursively with `-exec rm -r {} +`. */
function findRemoval(args: string[], state: LineState): boolean {
	let i = 0;
	while (/^-[HLP]$/.test(args[i] ?? "")) i++;
	const roots: string[] = [];
	while (args[i] && !args[i]?.startsWith("-")) roots.push(args[i++] as string);
	if (
		!(roots.length ? roots : ["."]).some((word) => coversWorkspace(word, state))
	)
		return false;
	let bounded = false;
	for (; i < args.length; i++) {
		const arg = args[i];
		if (arg === "-mindepth" && /^[01]$/.test(args[i + 1] ?? "")) i++;
		else if (arg === "-maxdepth" && Number(args[++i]) >= 1) bounded = true;
		else if (arg === "-delete") return !bounded;
		else if (arg === "-exec" || arg === "-execdir") {
			const end = args.findIndex((x, j) => j > i && (x === ";" || x === "+"));
			return (
				/(?:^|\/)rm$/.test(args[i + 1] ?? "") &&
				recursiveRemoval(
					args.slice(i + 2, end < 0 ? undefined : end),
					(word) => word === "{}",
				)
			);
		} else if (arg !== "-depth" && arg !== "-print" && arg !== "-a")
			return false;
	}
	return false;
}

const API_VALUES = new Set([
	"-H",
	"--header",
	"--hostname",
	"--input",
	"-f",
	"-F",
	"--field",
	"--raw-field",
	"--cache",
	"-q",
	"--jq",
	"-t",
	"--template",
	"--preview",
]);

/** Parse the endpoint independently of method order, request headers and body fields. */
function deletesRepository(args: string[]): boolean {
	const [group, verb] = args;
	if (group === "repo")
		return verb === "delete" && !args.some((a) => a === "--help" || a === "-h");
	if (group !== "api") return false;
	let method: string | undefined;
	let endpoint: string | undefined;
	let query: string | undefined;
	for (let i = 1; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === "--help" || arg === "-h") return false;
		if (arg === "--method" || arg === "-X") method = args[++i];
		else if (/^(?:--method=|-X)/.test(arg))
			method = arg.replace(/^(?:--method=|-X=?)/, "");
		else if (API_VALUES.has(arg)) {
			const value = args[++i];
			if (value?.startsWith("query=")) query = value;
		} else if (/^(?:--(?:raw-)?field=|-[fF]=?)query=/.test(arg)) query = arg;
		else if (!arg.startsWith("-")) endpoint ??= arg;
	}
	if (endpoint === "graphql")
		return /\bmutation\b[\s\S]*\bdeleteRepository\s*\(/.test(query ?? "");
	return (
		method?.toUpperCase() === "DELETE" &&
		/^\/?(?:repos\/[^/]+\/[^/]+|repositories\/\d+)\/?$/.test(
			endpoint?.split(/[?#]/, 1)[0] ?? "",
		)
	);
}

const DOCKER_VALUES = new Set([
	"-c",
	"--context",
	"-H",
	"--host",
	"--config",
	"-l",
	"--log-level",
	"--tlscacert",
	"--tlscert",
	"--tlskey",
	"-f",
	"--file",
	"-p",
	"--project-name",
	"--project-directory",
	"--profile",
	"--env-file",
	"--parallel",
	"--progress",
	"--ansi",
	"--filter",
	"-t",
	"--timeout",
]);

/** Distinguish Compose's -f FILE from rm's -f, and -v from a volume mount on run. */
function deletesVolumes(name: string, args: string[]): boolean {
	const verbs = name === "docker-compose" ? ["compose"] : [];
	let volumes = false;
	let dryRun = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === "--") break;
		if (arg === "--help" || arg === "-h") return false;
		if (!arg.startsWith("-")) {
			if (verbs.length < 2) verbs.push(arg);
		} else if (arg === "--dry-run" || arg.startsWith("--dry-run="))
			dryRun = !/=(false|0)$/i.test(arg);
		else if (
			arg === "--volumes" ||
			arg.startsWith("--volumes=") ||
			/^-[fsv]*v[fsv]*(?:=|$)/.test(arg)
		)
			volumes = !/=(false|0)$/i.test(arg);
		else if (
			DOCKER_VALUES.has(arg) &&
			!(arg === "-f" && (verbs.length > 1 || verbs[0] === "rm"))
		)
			i++;
	}
	const [group, verb] = verbs;
	if (group === "volume")
		return verb === "rm" || verb === "remove" || verb === "prune";
	if (!volumes) return false;
	if (group === "compose") return !dryRun && (verb === "down" || verb === "rm");
	if (group === "system") return verb === "prune";
	return (
		group === "rm" ||
		(group === "container" && (verb === "rm" || verb === "remove"))
	);
}

export function majorDeletion(
	name: string,
	args: string[],
	state: LineState,
): Held | undefined {
	if (name === "gh" && deletesRepository(args))
		return {
			reason: "deletes a remote repository",
			class: "shell.major-delete",
		};
	if (
		(name === "docker" || name === "docker-compose") &&
		deletesVolumes(name, args)
	)
		return { reason: "removes Docker volumes", class: "shell.major-delete" };
	if (
		(name === "rm" &&
			recursiveRemoval(args, (word) => coversWorkspace(word, state))) ||
		(name === "find" && findRemoval(args, state))
	)
		return {
			reason: "removes the workspace or its contents",
			class: "shell.major-delete",
		};
	return undefined;
}
