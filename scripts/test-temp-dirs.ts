import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** A run's directory. Short: a test's Unix socket below it must stay under the system's path limit. */
export const PREFIX = "rt";
/** The file in it that names the run's process. */
export const PID = ".test-run-pid";

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** The directories in `root` of runs that were killed before they could remove their own. */
export function abandonedTempDirs(root: string): string[] {
	return readdirSync(root)
		.filter((name) => name.startsWith(PREFIX))
		.map((name) => join(root, name))
		.filter((dir) => {
			const file = join(dir, PID);
			if (!existsSync(file)) return false;
			const pid = Number(readFileSync(file, "utf8"));
			return Number.isInteger(pid) && pid > 1 && !alive(pid);
		});
}
