/** A known option's effect on the search pattern and file arguments. */
type Role = "flag" | "files" | "pattern" | "pattern-file" | "exclude" | "glob";

interface Option {
	role: Role;
	attached?: string;
}

const COMMON = new Map<string, Role>([
	["--regexp", "pattern"],
	["--file", "pattern-file"],
	["--fixed-strings", "flag"],
	["--ignore-case", "flag"],
	["--line-number", "flag"],
	["--word-regexp", "flag"],
	["--invert-match", "flag"],
	["--files-with-matches", "flag"],
]);
const RG = new Map<string, Role>([
	["--glob", "glob"],
	["--iglob", "glob"],
	["--files", "files"],
	["--hidden", "flag"],
	["--no-ignore", "flag"],
	["--no-heading", "flag"],
	["--no-config", "flag"],
]);
const GREP = new Map<string, Role>([
	["--exclude", "exclude"],
	["--exclude-dir", "exclude"],
	["--recursive", "flag"],
]);

/** Only known arities. In a cluster the first value-taking flag consumes the entire suffix. */
function option(arg: string, rg: boolean): Option | undefined {
	if (arg.startsWith("--")) {
		const eq = arg.indexOf("=");
		const key = eq < 0 ? arg : arg.slice(0, eq);
		const role = COMMON.get(key) ?? (rg ? RG : GREP).get(key);
		if (!role) return undefined;
		if (eq < 0) return { role };
		if (role === "files" || role === "flag") return undefined;
		return { role, attached: arg.slice(eq + 1) };
	}
	const flags = rg ? "ainFvwxcloqHSsPuz" : "ainFvwxcloqHErRsh";
	for (let i = 1; i < arg.length; i++) {
		const ch = arg[i] as string;
		if (flags.includes(ch)) continue;
		if (ch !== "e" && ch !== "f" && !(rg && ch === "g")) return undefined;
		const role = ch === "e" ? "pattern" : ch === "f" ? "pattern-file" : "glob";
		return { role, attached: arg.slice(i + 1) || undefined };
	}
	return { role: "flag" };
}

/**
 * Keep the original checks except for proven search text and exclusions. Parse the whole argv
 * first: even a later -e or -f makes the first operand a path. An unknown option may consume
 * another word or change modes, so it invalidates the entire inference.
 */
export function searchInputs(
	name: string,
	args: readonly string[],
): readonly string[] {
	const rg = name === "rg";
	if (!rg && name !== "grep" && name !== "egrep" && name !== "fgrep")
		return args;
	const text = new Set<number>();
	const attachedFiles: string[] = [];
	let first: number | undefined;
	let implicit = true;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === "--") {
			first ??= i + 1;
			break;
		}
		if (arg === "-" || !arg.startsWith("-")) {
			first ??= i;
			continue;
		}
		// grep implementations differ on whether they parse options after an operand.
		if (!rg && first !== undefined) return args;
		const opt = option(arg, rg);
		if (!opt) return args;
		if (opt.role === "flag") continue;
		if (opt.role === "files") {
			implicit = false;
			continue;
		}
		const value = opt.attached ?? args[++i];
		if (value === undefined) return args;
		if (opt.role === "pattern" || opt.role === "pattern-file") implicit = false;
		if (opt.role === "pattern-file") {
			// -fNAME needs a check on NAME itself, as well as on the original argument.
			if (opt.attached !== undefined) attachedFiles.push(value);
		} else if (opt.role !== "glob" || value.startsWith("!")) text.add(i);
	}
	if (implicit && first !== undefined) text.add(first);
	return args.filter((_, i) => !text.has(i)).concat(attachedFiles);
}
