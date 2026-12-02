import { spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { chown } from "node:fs/promises";

/** What the runner server needs of the machine beyond plain files: dropping to a uid, and its powers as root. */
export interface RunnerHost {
	/** The argv that runs `argv` as `uid` (its own group, no supplementary groups, no capabilities). */
	asUser(uid: number, argv: readonly string[]): string[];
	/** Gives `path` (never a symlink the runner did not make) to `uid`. */
	chown(path: string, uid: number): Promise<void>;
	/** The uid that owns `path` itself, not what a symlink there points to; read at once, so a caller's order holds. */
	ownerOf(path: string): number;
	/** Kills every process running as `uid`. */
	killUser(uid: number): Promise<void>;
}

/** Spawns `argv` with no environment and no output, resolving to its exit code. */
export function runQuiet(argv: readonly string[]): Promise<number> {
	const [command, ...args] = argv;
	if (command === undefined) return Promise.resolve(127);
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			stdio: "ignore",
			env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin" },
		});
		child.on("error", () => resolve(127));
		child.on("close", (code) => resolve(code ?? 128));
	});
}

/**
 * The argv prefix that drops to `uid` for good. The container holds no CAP_SETPCAP, so the bounding
 * set cannot be cleared here; it does not need to be: the uid is not 0, no capability is inherited
 * or ambient, and no_new_privs stops a setuid or file-capability binary from granting one.
 */
export function setprivArgs(uid: number): string[] {
	return [
		"setpriv",
		`--reuid=${uid}`,
		`--regid=${uid}`,
		"--clear-groups",
		"--no-new-privs",
		"--inh-caps=-all",
		"--",
	];
}

/** The runner container's host: root with only the capabilities the runner needs, `setpriv` from util-linux. */
export function setprivHost(): RunnerHost {
	return {
		asUser: (uid, argv) => [...setprivArgs(uid), ...argv],
		chown: (path, uid) => chown(path, uid, uid),
		ownerOf: (path) => lstatSync(path).uid,
		// kill(-1) as the uid reaches exactly that uid's processes, except the killer itself, and
		// is atomic against fork, so nothing it misses can start again.
		killUser: async (uid) => {
			await runQuiet([
				...setprivArgs(uid),
				"bash",
				"-c",
				"kill -KILL -1 2>/dev/null; exit 0",
			]);
		},
	};
}
