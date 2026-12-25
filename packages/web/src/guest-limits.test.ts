import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GuestLimits, remember, Slots } from "./guests/limits.ts";
import { guestPage } from "./guests/page.ts";
import { resolveOptions } from "./options.ts";

test("the public guest modules reach neither app dispatch, the principal registry nor the database", () => {
	const directory = join(import.meta.dir, "guests");
	for (const file of readdirSync(directory, {
		recursive: true,
		encoding: "utf8",
	}).filter((f) => f.endsWith(".ts"))) {
		const text = readFileSync(join(directory, file), "utf8");
		expect(text).not.toMatch(
			/web_space_|principal_roles|principal_identities|\bIDENTITY\b|\bSQL\b/,
		);
		for (const { path } of new Bun.Transpiler({ loader: "ts" }).scanImports(
			text,
		))
			expect(path).not.toMatch(
				/(?:^|\/)(?:app\/|host\/|space\/|visitors\b|authz\b|console-)/,
			);
	}
});

test("the guest entry needs a separate host, listener, key and Google client settings", () => {
	const base = {
		dataDir: "/tmp/example",
		origin: "https://app.example.test",
		auth: { mode: "none" as const },
		appearance: { openCoordinator: true },
	};
	const good = {
		hostname: "guest.example.test",
		ownerName: "Example",
		listener: "guests",
		clientId: "example",
		clientSecret: "made up",
		owners: ["owner@example.test"],
	};
	expect(resolveOptions(base).spaces).toBeUndefined();
	for (const change of [
		{ hostname: "app.example.test" },
		{ hostname: "guest.example.test/path" },
		{ hostname: "app.example.test." },
		{ hostname: "app.example.test:8443" },
		{ hostname: "guest..example.test" },
		{ listener: "public" },
		{ keyFile: "session.key" },
		{ clientId: "" },
		{ clientSecret: "" },
		{ owners: [] },
	])
		expect(() =>
			resolveOptions({ ...base, spaces: { guests: { ...good, ...change } } }),
		).toThrow();
	expect(
		resolveOptions({ ...base, spaces: { guests: good } }).spaces?.guests
			?.listener,
	).toBe("guests");
});

test("each sign-in page escapes names and uses no script", async () => {
	for (const state of ["sign", "app", "refused", "away"] as const) {
		const page = await guestPage(
			state,
			"<em>Owner</em>",
			"<img onerror=bad>",
			"example.test",
		).text();
		expect(page).not.toMatch(/<script|<em>|<img/);
	}
});

test("request and database slots are bounded, pass along a vacancy, and time out", async () => {
	const limits = new GuestLimits();
	for (const [slots, count] of [
		[limits.requests, 8],
		[limits.database, 3],
	] as const) {
		const release = Promise.withResolvers<void>();
		let started = 0;
		const tasks = Array.from({ length: count + 32 }, () =>
			slots.run(async () => {
				started++;
				await release.promise;
				return true;
			}),
		);
		expect(started).toBe(count);
		expect((await slots.run(async () => new Response())).status).toBe(503);
		release.resolve();
		await Promise.all(tasks);
		expect(started).toBe(count + 32);
	}
	const short = new Slots(1, 1, 2);
	const held = Promise.withResolvers<void>();
	const first = short.run(() => held.promise);
	expect((await short.run(async () => new Response())).status).toBe(503);
	held.resolve();
	await first;
});

test("a reader has two slots and separate read/write minutes; code exchanges have global and per-IP bounds", async () => {
	const limits = new GuestLimits();
	const ok = async () => new Response();
	const hold = Promise.withResolvers<Response>();
	const pair = [
		limits.guest("one", false, () => hold.promise),
		limits.guest("one", true, () => hold.promise),
	];
	expect((await limits.guest("one", false, ok)).status).toBe(429);
	hold.resolve(new Response());
	await Promise.all(pair);
	for (const [write, max] of [
		[true, 20],
		[false, 60],
	] as const) {
		for (let i = 1; i < max; i++)
			expect((await limits.guest("one", write, ok)).status).toBe(200);
		expect((await limits.guest("one", write, ok)).status).toBe(429);
	}
	const four = Promise.withResolvers<Response>();
	const requests = Array.from({ length: 4 }, () =>
		limits.google("first", () => four.promise),
	);
	expect((await limits.google("next", ok)).status).toBe(503);
	four.resolve(new Response());
	await Promise.all(requests);
	expect((await limits.google("first", ok)).status).toBe(200);
	expect((await limits.google("first", ok)).status).toBe(429);
	for (let i = 0; i < 15; i++)
		expect((await limits.google(`ip${i}`, ok)).status).toBe(200);
	expect((await limits.google("last", ok)).status).toBe(429);
	const cache = new Map<string, number>();
	for (let i = 0; i <= 1000; i++) remember(cache, `${i}`, i);
	expect(cache.size).toBe(1000);
	expect(cache.has("0")).toBeFalse();
});
