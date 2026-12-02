import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockSharedDirs } from "./shared-dirs.ts";

const mode = (path: string) => statSync(path).mode & 0o7777;

test("a directory every uid may write is made root's alone; others, and missing ones, are left", () => {
	const root = mkdtempSync(join(tmpdir(), "runner-shared-"));
	const open = join(root, "tmp");
	const own = join(root, "own");
	mkdirSync(open);
	mkdirSync(own);
	chmodSync(open, 0o1777);
	chmodSync(own, 0o700);
	expect(lockSharedDirs([open, own, join(root, "missing")])).toEqual([open]);
	expect(mode(open)).toBe(0o755);
	expect(mode(own)).toBe(0o700);
});

test("one that cannot be made root's stops the server, naming the flags", () => {
	const root = mkdtempSync(join(tmpdir(), "runner-shared-"));
	const open = join(root, "shm");
	mkdirSync(open);
	chmodSync(open, 0o1777);
	const refused = (code: string) =>
		lockSharedDirs([open], () => {
			throw Object.assign(new Error(`chmod failed: ${code}`), { code });
		});
	expect(() => refused("EPERM")).toThrow(/--tmpfs \/tmp:mode=0755 --ipc none/);
	// A read-only one cannot be written either; the message queue root is never read-only.
	expect(refused("EROFS")).toEqual([]);
});
