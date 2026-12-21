import { majorDeletion } from "./shell-deletion.ts";
import {
	deviceTarget,
	type LineState,
	resolvePath,
	writable,
} from "./shell-paths.ts";
import type { Held } from "./shell-programs.ts";
import { type ShellPolicy, secretRedirect } from "./shell-secrets.ts";

const query = (reason: string): Held => ({ reason, class: "shell.query" });
const info = (arg: string | undefined) =>
	arg === "--help" || arg === "--version";

/** Git consumes the next word of -o and similar options even if it looks like a flag. */
const PUSH_VALUES = new Set([
	"-o",
	"--push-option",
	"--repo",
	"--receive-pack",
	"--exec",
]);
function simulatedPush(args: string[]): boolean {
	let dry = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === "--") break;
		if (PUSH_VALUES.has(arg)) i++;
		else if (arg === "--dry-run" || /^-[fnquv]*n[fnquv]*$/.test(arg))
			dry = true;
		else if (arg === "--no-dry-run") dry = false;
	}
	return dry;
}

/** Config names are metadata. A list of values and an explicitly supplied secret file are not. */
export function gitEffects(
	verb: string | undefined,
	args: string[],
	state: LineState,
	policy: ShellPolicy,
): Held | undefined {
	if (verb === "push" && simulatedPush(args)) return query("previews a push");
	if (
		((verb === "push" || verb === "reset" || verb?.startsWith("credential")) &&
			(args[0] === "--help" || (args.length === 1 && args[0] === "-h"))) ||
		((verb === "reset" || verb === "config") &&
			args.includes("--help") &&
			args.every((a) => ["--help", "--hard", "--list", "-l"].includes(a)))
	)
		return query("shows git usage");
	if (verb !== "config") return undefined;
	let names = false;
	let list = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === "--") break;
		if (arg === "-f" || arg === "--file" || arg.startsWith("--file=")) {
			const secret = secretRedirect(
				arg.startsWith("--file=") ? arg.slice(7) : args[++i],
				state,
				policy,
			);
			if (secret) return secret;
		} else if (arg === "--name-only") names = true;
		else if (arg === "--no-name-only") names = false;
		else if (arg === "--list" || arg === "-l" || (i === 0 && arg === "list"))
			list = true;
	}
	if (names && (list || args.some((a) => /credential/i.test(a))))
		return query("lists git configuration names");
	if (
		list ||
		args.some((a) => /(?:extraheader|access[.-]?token|password)/i.test(a))
	)
		return {
			reason: "reads git configuration values",
			class: "shell.secret-read",
		};
	return undefined;
}

const FIREWALL: Held = {
	reason: "changes the firewall",
	class: "shell.firewall",
};
const IPTABLES_CHANGES =
	/^(?:-[nvxL]*[AIDRFPENXZ]|--(?:append|insert|delete|replace|flush|policy|rename-chain|new-chain|delete-chain|zero)(?:=|$))/;
const IPTABLES_QUERIES = /^(?:-[nvx]*[LSC]|--(?:list|list-rules|check)(?:=|$))/;

function firewall(
	name: string,
	args: string[],
	state: LineState,
	policy: ShellPolicy,
): Held | undefined {
	if (/^ip6?tables(?:-legacy|-nft)?$/.test(name)) {
		if (args.some((arg) => IPTABLES_CHANGES.test(arg))) return FIREWALL;
		if (args.some((arg) => IPTABLES_QUERIES.test(arg)))
			return query("inspects firewall rules");
	}
	if (
		name === "ufw" &&
		(args[0] === "--dry-run" ||
			args[0] === "show" ||
			args[0] === "help" ||
			args[0] === "version" ||
			(args[0] === "app" && /^(list|info)$/.test(args[1] ?? "")))
	)
		return query("inspects or previews firewall rules");
	if (name === "nft") {
		let check = false;
		for (let i = 0; i < args.length; i++) {
			const arg = args[i] as string;
			if (arg === "-f" || arg === "--file" || arg.startsWith("--file=")) {
				const file = arg.startsWith("--file=") ? arg.slice(7) : args[++i];
				const read = secretRedirect(file, state, policy);
				if (read) return read;
			} else if (arg === "-c" || arg === "--check") check = true;
			else if (arg === "--" || !arg.startsWith("-")) break;
		}
		if (check) return query("checks firewall rules");
		// A single nft call can submit a list and a mutation together.
		if (
			args.some((a) =>
				/(?:^|[;\n]\s*)(?:add|insert|create|delete|destroy|replace|reset|flush|rename|include)\b/.test(
					a,
				),
			)
		)
			return FIREWALL;
		if (/^(?:list|describe|get|monitor)(?:\s|$)/.test(args[0] ?? ""))
			return query("inspects firewall rules");
	}
	return undefined;
}

/** A usage flag is meaningful for its program, not for a command sudo runs or a file operand. */
function information(name: string, args: string[]): boolean {
	const [only] = args;
	if (args.length === 1 && only) {
		if (info(only)) return true;
		if (name === "sudo" && ["-V", "-h", "-l", "-ll", "--list"].includes(only))
			return true;
		if (
			/^(?:su|mkfs(?:\..+)?|ip6?tables)$/.test(name) &&
			(only === "-V" || only === "-h")
		)
			return true;
		if (name === "nft" && (only === "-v" || only === "-h")) return true;
		if (name === "shutdown" && only === "--show") return true;
	}
	if (
		name === "sudo" &&
		(only === "-n" || only === "--non-interactive") &&
		args.length === 2
	)
		return information(name, args.slice(1));
	// Only the ext tools' lowercase -n simulates. mkfs can pass -N (inode count) through.
	if (/^mkfs\.ext[234]$/.test(name) && only === "-n") return true;
	if (name === "shutdown" && (only === "--dry-run" || only === "-k"))
		return true;
	if (name === "compgen") return true;
	if (name === "printenv")
		return (
			args.length > 0 &&
			args.every((arg) =>
				/^(?:PATH|HOME|PWD|LANG|SHELL|TMPDIR|USER|TERM)$/.test(arg),
			)
		);
	if (name === "gh" && args[0] === "auth")
		return args.length === 3 && (args[2] === "--help" || args[2] === "-h");
	return false;
}

/** dd may copy a secret and overwrite a disk in the same call. tee writes every operand. */
function copies(
	name: string,
	args: string[],
	state: LineState,
	policy: ShellPolicy,
): Held[] {
	const found: Held[] = [];
	for (const arg of args) {
		if (name === "dd" && arg.startsWith("if=")) {
			const read = secretRedirect(arg.slice(3), state, policy);
			if (read) found.push(read);
		}
		if (name === "tee" ? arg.startsWith("-") : !arg.startsWith("of=")) continue;
		const path = name === "dd" ? arg.slice(3) : arg;
		if (
			deviceTarget(path, state) ||
			(name === "dd" && resolvePath(path, state) === undefined)
		)
			found.push({ reason: `writes to ${path}`, class: "shell.disk" });
		else if (!writable(path, state) || name === "dd")
			found.push({ reason: `writes to ${path}`, class: "shell.write" });
	}
	if (name === "dd" && !found.length)
		found.push(query("copies data to standard output"));
	return found;
}

const POWER = new Set(["poweroff", "reboot", "halt", "kexec", "soft-reboot"]);
const SYSTEMCTL_VALUES = new Set([
	"-H",
	"--host",
	"-M",
	"--machine",
	"--when",
	"--message",
	"--root",
	"--image",
	"--boot-loader-entry",
	"--boot-loader-menu",
]);

function changesPower(args: string[]): boolean {
	let preview = false;
	let verb: string | undefined;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (SYSTEMCTL_VALUES.has(arg)) i++;
		else if (arg === "--dry-run" || arg === "--help") preview = true;
		else if (!arg.startsWith("-")) verb ??= arg;
	}
	return !preview && POWER.has(verb ?? "");
}

/** Keep every legacy hold, but give informational calls a separately opt-in class.
 * A formerly unheld query needs no new hold. Recognized destructive effects do. */
export function effectsOf(
	name: string,
	args: string[],
	state: LineState,
	policy: ShellPolicy,
	held: Held | undefined,
	lateOperands: boolean,
): Held[] | undefined {
	const deletion = majorDeletion(name, args, state);
	if (deletion) return [deletion];
	if (name === "systemctl" && changesPower(args))
		return [{ reason: "stops or restarts the host", class: "shell.power" }];
	const rules = firewall(name, args, state, policy);
	if (rules && rules.class !== "shell.query") return [rules];
	// xargs can turn a version flag into a formatter call, append a secret name to
	// printenv or supply dd's entire destination. Keep those programs' original holds.
	if (lateOperands && name !== "tee") return undefined;
	if (rules) return held ? [rules] : [];
	if (held && information(name, args)) return [query(`inspects ${name}`)];
	if (name === "dd" || name === "tee") return copies(name, args, state, policy);
	return undefined;
}
