import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { BUILDER } from "../builder/limits.ts";

export const CHECK_PREFIX = "space-check-";
// Even with its wait a build is over in half an hour.
const OLD_MS = 60 * 60_000;

async function sweep(root: string, failed: (error: unknown) => void) {
	const uid = process.getuid?.();
	if (uid === undefined) return;
	const before = Date.now() - OLD_MS;
	for (const name of await readdir(root)) {
		if (
			!name.startsWith(CHECK_PREFIX) ||
			!/^[a-zA-Z0-9_-]{6}$/.test(name.slice(CHECK_PREFIX.length))
		)
			continue;
		const path = join(root, name);
		try {
			const info = await lstat(path);
			if (info.uid === uid && info.isDirectory() && info.mtimeMs < before)
				await rm(path, { recursive: true, force: true });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed(error);
		}
	}
}

/** A crash skips the check's finally. Look for leftovers at startup and every hour. */
export function cleanChecks(failed: (error: unknown) => void) {
	let running: Promise<void> | undefined;
	const clean = () => {
		running ??= sweep(BUILDER.checkRoot(), failed)
			.catch(failed)
			.finally(() => {
				running = undefined;
			});
	};
	clean();
	const timer = setInterval(clean, BUILDER.cleanMs);
	return async () => {
		clearInterval(timer);
		await running;
	};
}
