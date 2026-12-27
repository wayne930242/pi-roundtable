import { afterAll, expect, spyOn, test } from "bun:test";
import { createDecipheriv, createHash } from "node:crypto";
import * as fs from "node:fs";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vaultCustody } from "./custody.ts";

const dir = mkdtempSync(join(tmpdir(), "vault-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const first = Buffer.alloc(32, 11);
const line = first.toString("base64url");
const second = Buffer.alloc(32, 17).toString("base64url");
const content = "made-up-token-for-a-test";
const place = {
	owner: "owner",
	note: "note",
	contentVersion: 1,
	host: "api.example.test",
	place: "bearer",
	header: null,
	write: false,
} as const;
function load(text: string, mode = 0o600) {
	const file = join(dir, `${crypto.randomUUID()}.vault-key`);
	writeFileSync(file, text);
	chmodSync(file, mode);
	return vaultCustody(file);
}

test("an unavailable key never prevents boot or exposes the file", () => {
	expect(vaultCustody().state()).toEqual({
		ready: false,
		reason: "not-set-up",
	});
	for (const path of ["relative", dir, join(dir, "absent")]) {
		const locked = vaultCustody(path);
		expect(locked.state()).toEqual({ ready: false, reason: "unreadable" });
		expect(() => locked.seal(place, content)).toThrow("locked");
	}
	for (const mode of [0o604, 0o640])
		expect(load(line, mode).state()).toEqual({
			ready: false,
			reason: "too-open",
		});
	for (const text of [
		"",
		"\n",
		line.slice(1),
		`${line}x`,
		`${line}\nshort`,
		`${line}\n\n${second}`,
		`${line.slice(1)}!`,
		`${line.slice(0, -1)}B`,
	]) {
		expect(load(text).state()).toEqual({ ready: false, reason: "malformed" });
	}
});

test("even mode 0600 is too open when a different account owns the key file", () => {
	const path = join(dir, "ownership.vault-key");
	writeFileSync(path, line, { mode: 0o600 });
	const file = fs.statSync(path);
	const uid = file.uid;
	const metadata = spyOn(fs, "fstatSync").mockReturnValue(file);
	try {
		file.uid = uid + 1;
		expect(vaultCustody(path).state()).toEqual({
			ready: false,
			reason: "too-open",
		});
		for (const allowed of [0, uid]) {
			file.uid = allowed;
			expect(vaultCustody(path).state()).toEqual({ ready: true });
		}
	} finally {
		metadata.mockRestore();
	}
});

test("only ciphertext, nonce and key id leave custody; bytes match the v1 format", () => {
	const vault = load(`${line}\n`);
	expect(vault.state()).toEqual({ ready: true });
	const row = vault.seal(place, content);
	expect(Object.keys(row).sort()).toEqual(["keyId", "nonce", "sealed"]);
	expect(row.keyId).toBe(
		createHash("sha256")
			.update("rt-vault-key")
			.update(first)
			.digest("hex")
			.slice(0, 16),
	);
	expect(row.nonce).toHaveLength(12);
	expect(row.sealed).toHaveLength(content.length + 16);
	expect(row.sealed.includes(content)).toBe(false);
	expect(vault.seal(place, content).nonce).not.toEqual(row.nonce);
	const decipher = createDecipheriv("aes-256-gcm", first, row.nonce);
	decipher.setAAD(
		Buffer.from(
			JSON.stringify([
				"rt-vault-note.v1",
				"owner",
				"note",
				1,
				"api.example.test",
				"bearer",
				null,
				false,
			]),
		),
	);
	decipher.setAuthTag(row.sealed.subarray(-16));
	expect(
		Buffer.concat([
			decipher.update(row.sealed.subarray(0, -16)),
			decipher.final(),
		]).toString(),
	).toBe(content);
	expect(vault.open(place, row)).toBe(content);
	expect(() => vault.seal(place, "x".repeat(16385))).toThrow();
});

test("a moved team still opens; any change to the binding, tag or nonce locks the value", async () => {
	const vault = load(line);
	const before = { ...place, team: "before" };
	const after = { ...place, team: "after" };
	const row = vault.seal(before, content);
	expect(vault.open(after, row)).toBe(content);
	for (const change of [
		{ owner: "another" },
		{ note: "another" },
		{ contentVersion: 2 },
		{ host: null },
		{ host: "other.example.test" },
		{ place: "header" as const },
		{ header: "X-Test" },
		{ write: true },
	]) {
		expect(() => vault.open({ ...place, ...change }, row)).toThrow("locked");
	}
	let calls = 0;
	for (const change of [
		{ keyId: "other" },
		{ nonce: Buffer.alloc(12) },
		{ sealed: Buffer.alloc(16) },
		{ sealed: row.sealed.subarray(1) },
	]) {
		await expect(
			vault.use(place, { ...row, ...change }, async () => ++calls),
		).rejects.toThrow("locked");
	}
	expect(calls).toBe(0);
});

test("only the first key seals and a missing old key locks only its own rows", () => {
	const old = load(line);
	const both = load(`${second}\r\n${line}\r\n`);
	const current = load(second);
	const row = old.seal(place, content);
	expect(both.open(place, row)).toBe(content);
	expect(() => current.open(place, row)).toThrow("locked");
	expect(() => vaultCustody().open(place, row)).toThrow("locked");
	const next = both.seal(place, content);
	expect(current.open(place, next)).toBe(content);
	expect(() => old.open(place, next)).toThrow("locked");
});

test("use enters immediately and wipes the buffer after success and failure", async () => {
	const vault = load(line);
	const row = vault.seal(place, content);
	for (const fail of [false, true]) {
		let seen: Buffer | undefined;
		const run = vault.use(place, row, async (value) => {
			seen = value;
			await Promise.resolve();
			expect(value.toString()).toBe(content);
			if (fail) throw new Error("test failure");
			return "answer";
		});
		expect(seen?.toString()).toBe(content);
		if (fail) await expect(run).rejects.toThrow("test failure");
		else expect(await run).toBe("answer");
		expect(seen).toEqual(Buffer.alloc(content.length));
	}
});
