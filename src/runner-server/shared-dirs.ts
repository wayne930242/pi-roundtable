import { chmodSync, statSync } from "node:fs";

/** The message queue root: `mq_open` creates in it whether or not it is mounted anywhere. */
const MQUEUE = "/dev/mqueue";

/**
 * Directories a container gets that every uid may write, where one conversation could leave
 * something for another to find or trip on: `/tmp`, POSIX shared memory, and message queues.
 */
export const SHARED_DIRS: readonly string[] = ["/tmp", "/dev/shm", MQUEUE];

/**
 * Makes each of `dirs` that every uid may write root's alone (0755), returning those it changed.
 * The flags `--tmpfs /tmp:mode=0755 --ipc none` leave nothing for it to do but the message queue
 * root, which no flag reaches; for a sidecar started without them it closes the rest. A read-only
 * directory is left as it is, since no one writes it, except the message queue root, which a
 * read-only mount does not close. Throws when a directory stays writable by every uid.
 */
export function lockSharedDirs(
	dirs: readonly string[] = SHARED_DIRS,
	chmod: (path: string, mode: number) => void = chmodSync,
): string[] {
	const locked: string[] = [];
	for (const dir of dirs) {
		let mode: number;
		try {
			mode = statSync(dir).mode;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		if ((mode & 0o002) === 0) continue;
		try {
			chmod(dir, 0o755);
			locked.push(dir);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EROFS" && dir !== MQUEUE)
				continue;
			throw new Error(
				`${dir} is writable by every uid and could not be made root's (${(error as Error).message}); run the runner container with --tmpfs /tmp:mode=0755 --ipc none`,
			);
		}
	}
	return locked;
}
