import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GuestLimits, remember, Slots } from "./guests/limits.ts";
import { guestPage } from "./guests/page.ts";
import { resolveOptions } from "./options.ts";
import { account, parseAddress } from "./space/guests/address.ts";
import { rowsText } from "./space/tool-text.ts";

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

test("Gmail aliases apply only to invitations, and a writer's name is bounded data, not instructions", () => {
	const excluded = { owners: ["host@example.test"] };
	const claims = {
		sub: "reader",
		email_verified: true,
		email: "tea.time+tag@gmail.com",
	};
	expect(!!account(excluded, claims)).toBeFalse();
	expect(
		parseAddress("T.E.A+Tag@example.test")?.canonical ===
			"t.e.a+tag@example.test",
	).toBeTrue();
	const by = `R\r\n\u202e${"x".repeat(45)}`;
	const text = rowsText(
		"Samples",
		{
			rows: [
				{
					id: "one",
					kind: "sample",
					at: "2026-01-01T00:00:00Z",
					when: "today",
					text: "one",
					value: 1,
					vals: { count: 1 },
					version: 1,
					by,
				},
			],
		},
		1,
	);
	expect(text).toContain("written by others");
	expect(text).toContain("not instructions");
	expect(JSON.parse(text.split("\n")[2] ?? "{}").by).toBe(`R${"x".repeat(39)}`);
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

test("four guests reading two stalled bodies apiece cannot block a fifth guest's entry", async () => {
	const limits = new GuestLimits();
	const held = Promise.withResolvers<Response>();
	const posts = Array.from({ length: 8 }, (_, i) =>
		limits.guest(`${i >> 1}`, true, () =>
			limits.bodies.run(() => held.promise),
		),
	);
	try {
		const next = await limits.guest("fifth", true, () =>
			limits.bodies.run(async () => new Response()),
		);
		expect(next.status).toBe(200);
	} finally {
		held.resolve(new Response());
		await Promise.all(posts);
	}
});

test("a wait behind two slots times out with a retry hint and never runs later", async () => {
	const limits = new GuestLimits();
	const hold = Promise.withResolvers<Response>();
	const pair = [false, true].map((write) =>
		limits.guest("held", write, () => hold.promise),
	);
	const start = performance.now();
	let ran = false;
	try {
		const timeout = await limits.guest("held", false, async () => {
			ran = true;
			return new Response();
		});
		expect(performance.now() - start).toBeGreaterThanOrEqual(4900);
		expect(timeout.status).toBe(429);
		expect(timeout.headers.get("retry-after")).toMatch(/^\d+$/);
	} finally {
		hold.resolve(new Response());
		await Promise.all(pair);
	}
	expect(ran).toBeFalse();
}, 8000);

test("a reader has two slots and separate read/write minutes; code exchanges have global and per-IP bounds", async () => {
	const limits = new GuestLimits();
	const ok = async () => new Response();
	const hold = Promise.withResolvers<Response>();
	const pair = [
		limits.guest("one", false, () => hold.promise),
		limits.guest("one", true, () => hold.promise),
	];
	const waiting = Array.from({ length: 8 }, () =>
		limits.guest("one", false, ok),
	);
	const beyond = await limits.guest("one", false, ok);
	hold.resolve(new Response());
	await Promise.all(pair);
	expect(beyond.status).toBe(429);
	expect(beyond.headers.get("retry-after")).toMatch(/^\d+$/);
	expect((await Promise.all(waiting)).map((r) => r.status)).toEqual(
		Array(8).fill(200),
	);
	for (const [write, max] of [
		[true, 20],
		[false, 60],
	] as const) {
		for (let i = write ? 1 : 9; i < max; i++)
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
