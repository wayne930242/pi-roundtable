import { afterAll } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PID, PREFIX } from "./test-temp-dirs.ts";

/**
 * One temporary directory for this whole `bun test` run, removed when the run ends. What a test
 * leaves there goes with it, also when the test failed or never stopped its host.
 */
export function ownTempDir(): void {
	const before = process.env.TMPDIR;
	const dir = mkdtempSync(join(tmpdir(), PREFIX));
	writeFileSync(join(dir, PID), String(process.pid));
	process.env.TMPDIR = dir;
	// `bun test` ends without an `exit` event; a preload's hook runs once, after every test file.
	afterAll(() => {
		if (before === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = before;
		// A child that still writes must not fail the run; the sweep takes what stays.
		try {
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
		} catch (error) {
			console.warn(`left ${dir}: ${error}`);
		}
	});
}
