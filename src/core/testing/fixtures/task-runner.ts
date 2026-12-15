import { expect } from "bun:test";

/** Use an actual, reaped child in our own PID namespace, never a guessed unused number. */
export async function exitedChild() {
	const child = Bun.spawn(
		[process.execPath, "--no-env-file", "-e", "process.exit(0)"],
		{ env: {} },
	);
	expect(await child.exited).toBe(0);
	expect(child.pid).toBeGreaterThan(1);
	expect(child.pid).not.toBe(process.pid);
	return child.pid;
}
