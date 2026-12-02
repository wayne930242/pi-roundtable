import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FileOpRequest, fileOp } from "./file-helper.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "runner-files-")));
const dir = join(base, "conv");
const other = join(base, "other");
mkdirSync(dir);
mkdirSync(other);
writeFileSync(join(other, "secret.txt"), "theirs");
writeFileSync(join(dir, "mine.txt"), "mine");
symlinkSync(join(other, "secret.txt"), join(dir, "out-link"));
symlinkSync(other, join(dir, "out-dir"));
symlinkSync(join(dir, "mine.txt"), join(dir, "in-link"));

const op = (request: Record<string, unknown>) =>
	fileOp({ dir, ...request } as FileOpRequest);
const b64 = (text: string) => Buffer.from(text).toString("base64");

test("a file inside reads back, and through a symlink that stays inside", async () => {
	expect(
		await op({ op: "read", path: join(dir, "mine.txt"), maxBytes: 100 }),
	).toEqual({ ok: true, result: { data: b64("mine") } });
	expect(
		await op({ op: "read", path: join(dir, "in-link"), maxBytes: 100 }),
	).toEqual({ ok: true, result: { data: b64("mine") } });
});

test(".. and paths elsewhere are refused before anything is touched", async () => {
	for (const path of [
		join(dir, "..", "other", "secret.txt"),
		join(other, "secret.txt"),
		"/etc/hosts",
		"mine.txt",
	])
		expect(await op({ op: "read", path, maxBytes: 100 })).toMatchObject({
			ok: false,
			code: "outside",
		});
});

test("a symlink that leads outside is refused for every operation", async () => {
	const link = join(dir, "out-link");
	for (const request of [
		{ op: "read", path: link, maxBytes: 100 },
		{ op: "stat", path: link },
		{ op: "access", path: link, mode: "r" },
		{ op: "detect-image", path: link },
		{ op: "write", path: link, data: b64("x"), maxBytes: 100 },
		{
			op: "write",
			path: join(dir, "out-dir", "new.txt"),
			data: b64("x"),
			maxBytes: 100,
		},
		{ op: "mkdir", path: join(dir, "out-dir", "sub", "deeper") },
	] as const)
		expect(await op(request as never)).toMatchObject({
			ok: false,
			code: "outside",
		});
	expect(readFileSync(join(other, "secret.txt"), "utf8")).toBe("theirs");
});

test("write creates and replaces a file, mkdir makes the parents", async () => {
	expect(await op({ op: "mkdir", path: join(dir, "a", "b") })).toEqual({
		ok: true,
		result: {},
	});
	const path = join(dir, "a", "b", "c.txt");
	expect(
		await op({ op: "write", path, data: b64("one"), maxBytes: 100 }),
	).toEqual({ ok: true, result: {} });
	await op({ op: "write", path, data: b64("two"), maxBytes: 100 });
	expect(readFileSync(path, "utf8")).toBe("two");
	expect(
		await op({
			op: "write",
			path: join(dir, "nope", "x"),
			data: b64("x"),
			maxBytes: 100,
		}),
	).toMatchObject({ ok: false, code: "not-found" });
});

test("files past the byte cap are refused both ways", async () => {
	writeFileSync(join(dir, "big.bin"), Buffer.alloc(200));
	expect(
		await op({ op: "read", path: join(dir, "big.bin"), maxBytes: 100 }),
	).toMatchObject({ ok: false, code: "too-large" });
	expect(
		await op({
			op: "write",
			path: join(dir, "big2.bin"),
			data: Buffer.alloc(101).toString("base64"),
			maxBytes: 100,
		}),
	).toMatchObject({ ok: false, code: "too-large" });
});

test("stat names the resolved path, access checks the mode, a directory is not a file", async () => {
	expect(await op({ op: "stat", path: join(dir, "in-link") })).toEqual({
		ok: true,
		result: {
			kind: "file",
			size: 4,
			mtimeMs: expect.any(Number),
			path: join(dir, "mine.txt"),
		},
	});
	expect(await op({ op: "stat", path: dir })).toMatchObject({
		ok: true,
		result: { kind: "directory", path: dir },
	});
	expect(
		await op({ op: "access", path: join(dir, "mine.txt"), mode: "rw" }),
	).toEqual({ ok: true, result: {} });
	expect(
		await op({ op: "access", path: join(dir, "missing"), mode: "r" }),
	).toMatchObject({ ok: false, code: "not-found" });
	expect(await op({ op: "read", path: dir, maxBytes: 100 })).toMatchObject({
		ok: false,
		code: "not-a-file",
	});
});

test("detect-image sniffs the magic bytes", async () => {
	const png = Buffer.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
	]);
	writeFileSync(join(dir, "pic"), png);
	expect(await op({ op: "detect-image", path: join(dir, "pic") })).toEqual({
		ok: true,
		result: { mimeType: "image/png" },
	});
	expect(await op({ op: "detect-image", path: join(dir, "mine.txt") })).toEqual(
		{ ok: true, result: { mimeType: null } },
	);
});
