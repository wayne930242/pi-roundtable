import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { chmodSync } from "node:fs";
import { describeDb } from "pi-roundtable/testing";
import { APP_MIGRATIONS } from "../app/migrations.ts";
import { ORIGIN, ofType } from "../testing/e-host.ts";
import { pocketHost } from "../testing/pocket-host.ts";
import {
	entry,
	principal,
	testKey,
	type VaultHost,
	vaultHost,
} from "../testing/vault-host.ts";
import { vaultCustody } from "./custody.ts";

test("group or other write access also disqualifies the key file", () => {
	const keyFile = testKey();
	try {
		for (const mode of [0o620, 0o602]) {
			chmodSync(keyFile, mode);
			expect(vaultCustody(keyFile).state()).toEqual({
				ready: false,
				reason: "too-open",
			});
		}
	} finally {
		chmodSync(keyFile, 0o600);
	}
});

describeDb("the owner's sealed notes", () => {
	let app: VaultHost;
	beforeAll(async () => {
		app = await vaultHost();
	});
	afterAll(async () => app?.stop());

	test("the gated owner alone gets the state; a principal header is mandatory", async () => {
		expect(await app.config()).toMatchObject({ vault: { ready: true } });
		expect(await app.config("member")).not.toHaveProperty("vault");
		try {
			app.gate(true);
			expect(await app.config()).not.toHaveProperty("vault");
		} finally {
			app.gate(false);
		}
		const path = `/${crypto.randomUUID()}/vault`;
		for (const [who, headers] of [
			["owner", {}],
			["member", principal],
			["other", principal],
		] as const)
			expect((await app.request(path, "PUT", entry, who, headers)).status).toBe(
				404,
			);
	});

	test("only open returns the value; concurrent creation, immutable kind, database check, versioned resealing", async () => {
		const { call, sql, team } = app;
		const id = crypto.randomUUID();
		const path = `${id}/vault`;
		const page = await app.ready();
		const warn = spyOn(app.logger, "warn");
		try {
			const [first, retry] = await Promise.all([
				call(path, "PUT", entry),
				call(path, "PUT", entry),
			]);
			expect(first).toEqual(retry);
			expect(first).toMatchObject({
				id,
				kind: "vault",
				body: "",
				version: 1,
				vault: {
					state: "ready",
					contentVersion: 1,
					host: entry.host,
					length: entry.content.length,
					lines: 1,
					checks: expect.arrayContaining(["sendable"]),
				},
			});
			expect(await page.take(ofType("pocket"))).toEqual({
				type: "pocket",
				ids: [id],
			});
			expect(
				await call(path, "PUT", { ...entry, content: "other-value" }, 409),
			).toEqual({ current: first });
			const text = crypto.randomUUID();
			const plain = await app.put(text, { body: "plain" });
			expect(plain).toMatchObject({ kind: "text", vault: null });
			expect(await call(`${text}/vault`, "PUT", entry, 409)).toEqual({
				current: plain,
			});
			await expect(
				sql`UPDATE web_pocket_notes SET body='words' WHERE team_id=${team} AND id=${id}`,
			).rejects.toThrow();
			for (const migration of APP_MIGRATIONS.filter((m) =>
				m.name.startsWith("web-vault-"),
			))
				await migration.up(sql);
			const current = await call(id, "PATCH", {
				title: "New",
				pinned: true,
				color: "sky",
				version: 1,
			});
			expect(current).toMatchObject({
				version: 2,
				vault: { contentVersion: 1 },
			});
			await call(
				path,
				"PATCH",
				{ contentVersion: 1, write: true, host: "different.test" },
				400,
			);
			const changed = await call(path, "PATCH", {
				contentVersion: 1,
				write: false,
			});
			expect(changed).toMatchObject({
				version: 3,
				vault: { contentVersion: 2, write: false },
			});
			expect(
				await call(`${path}/open`, "POST", { contentVersion: 1 }, 409),
			).toEqual({ current: changed });
			expect(await call(`${path}/open`, "POST", { contentVersion: 2 })).toEqual(
				{ content: entry.content },
			);
			expect(
				await call(path, "PATCH", { contentVersion: 1, write: false }, 409),
			).toEqual({ current: changed });
			const listing = await app.page(`?ids=${id}`);
			expect([changed]).toEqual(listing.notes);
			const rows =
				await sql`SELECT n.*, v.* FROM web_pocket_notes n JOIN web_vault_contents v ON v.note_id=n.id AND v.team_id=n.team_id WHERE n.id=${id} AND n.team_id=${team}`;
			expect(rows[0].sealed).toHaveLength(entry.content.length + 16);
			expect(
				JSON.stringify([
					app.replies,
					listing,
					page.frames,
					warn.mock.calls,
					rows,
				]),
			).not.toContain(entry.content);
			expect(JSON.stringify(listing)).not.toMatch(/sealed"|nonce|keyId|key_id/);
		} finally {
			warn.mockRestore();
			page.close();
		}
	});

	test("reject unsafe destinations, malformed fields and oversized content before saving", async () => {
		for (const change of [
			{ host: new URL(ORIGIN).hostname },
			{ host: "127.0.0.1" },
			{ place: "header", header: "Host" },
			{ body: "plain" },
			{ content: "a".repeat(16385) },
			{ title: "x".repeat(513) },
			{ content: "\ud800" },
		])
			await app.call(
				`${crypto.randomUUID()}/vault`,
				"PUT",
				{ ...entry, ...change },
				400,
			);
	});

	test("a missing key locks the old content, not its replacement; revoking twice never restores it", async () => {
		const id = crypto.randomUUID();
		const path = `${id}/vault`;
		const { call, sql, team } = app;
		await call(path, "PUT", entry);
		await sql`UPDATE web_vault_contents SET key_id='unknown' WHERE note_id=${id} AND team_id=${team}`;
		expect((await app.page(`?ids=${id}`)).notes[0]).toMatchObject({
			vault: { state: "locked" },
		});
		await call(`${path}/open`, "POST", { contentVersion: 1 }, 423);
		await call(path, "PATCH", { contentVersion: 1, write: false }, 423);
		const { title: _title, ...replacement } = entry;
		await call(path, "PATCH", { contentVersion: 1, ...replacement });
		const revoked = await call(path, "DELETE");
		expect(revoked).toMatchObject({ vault: { state: "revoked" } });
		expect(await call(path, "DELETE")).toEqual(revoked);
		await call(`${path}/open`, "POST", { contentVersion: 2 }, 423);
		await call(path, "PATCH", { contentVersion: 2, write: false }, 423);
		expect(
			await call(path, "PATCH", {
				contentVersion: 2,
				...replacement,
				host: null,
			}),
		).toMatchObject({
			vault: { state: "ready", contentVersion: 3, host: null },
		});
	});
});

describeDb("vault startup", () => {
	test("an unset key is explained and refuses creation", async () => {
		const app = await pocketHost();
		try {
			expect(await app.config()).toMatchObject({
				vault: { ready: false, reason: "not-set-up" },
			});
			const r = await app.request(
				`/${crypto.randomUUID()}/vault`,
				"PUT",
				entry,
				"owner",
				principal,
			);
			expect(r.status).toBe(503);
			expect(await r.json()).toMatchObject({ reason: "not-set-up" });
		} finally {
			await app.stop();
		}
	});

	test("failed erasure leaves a disabled note, retried after a team move; a live note still opens", async () => {
		const first = await vaultHost();
		const live = `${crypto.randomUUID()}/vault`;
		const id = crypto.randomUUID();
		const path = `${id}/vault`;
		try {
			await first.call(live, "PUT", entry);
			await first.call(path, "PUT", entry);
			await first.sql.unsafe(
				`ALTER TABLE web_vault_contents ADD CONSTRAINT test_erase CHECK (note_id <> '${id}' OR sealed IS NOT NULL) NOT VALID`,
			);
			try {
				expect(await first.call(path, "DELETE")).toMatchObject({
					vault: { state: "erasing" },
				});
				await first.call(`${path}/open`, "POST", { contentVersion: 1 }, 423);
			} finally {
				await first.sql`ALTER TABLE web_vault_contents DROP CONSTRAINT test_erase`;
			}
		} finally {
			await first.stop();
		}
		const moved = await vaultHost({ formerIds: [first.team] });
		try {
			expect(
				await moved.call(`${live}/open`, "POST", { contentVersion: 1 }),
			).toEqual({ content: entry.content });
			expect((await moved.page(`?ids=${id}`)).notes[0]).toMatchObject({
				vault: { state: "revoked" },
			});
			expect(
				(
					await moved.sql`SELECT sealed, nonce, key_id FROM web_vault_contents WHERE note_id=${id}`
				)[0],
			).toEqual({ sealed: null, nonce: null, key_id: null });
		} finally {
			await moved.stop();
		}
	}, 20000);
});
