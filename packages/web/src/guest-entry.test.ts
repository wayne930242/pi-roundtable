import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { partial, silentLogger } from "pi-roundtable/testing";
import type { GuestDesk } from "./guests/desk.ts";
import { guestListener } from "./guests/door.ts";
import { GUEST_COOKIE, newToken, tokenHash } from "./guests/sessions.ts";
import { entryWords } from "./i18n/zh-tw-guests.ts";
import { pretendGoogle } from "./testing/guest-provider.ts";
import { guestEntry } from "./web-plugin-guests.ts";

const options = {
	hostname: "shared.example.test",
	listener: "guests",
	clientId: "guest-client",
	clientSecret: "example-secret",
	owners: ["owner@example.test"],
	ownerName: "Sam",
};
const origin = `https://${options.hostname}`;
const reader = newToken();
const other = newToken();
const space = `/api/spaces/${crypto.randomUUID()}`;
const frame = `${space}/frame/${"a".repeat(64)}`;
function door(serve: GuestDesk["serve"] = async () => new Response()) {
	const route = guestListener({
		options,
		key: Buffer.alloc(32),
		assets: new Map(),
		logger: silentLogger(),
		presentation: { timeZone: "UTC", locale: "zh-TW", look: "vellum" },
		desk: {
			serve,
			arrived() {},
			async logout() {},
			async signIn() {
				return true;
			},
			async session(hash) {
				const id =
					hash === tokenHash(reader)
						? "one"
						: hash === tokenHash(other)
							? "two"
							: undefined;
				if (!id) return { code: "signed_out" };
				return {
					id,
					hash,
					team: "team",
					name: "Test",
					address: "test@example.test",
					expiresAt: new Date(Date.now() + 60000).toISOString(),
				};
			},
		},
	});
	return async (
		path: string,
		token = "",
		body?: ReadableStream<Uint8Array>,
		pending?: string,
		headers?: Record<string, string>,
	) => {
		const request = new Request(origin + path, {
			method: body ? "POST" : "GET",
			headers: {
				host: options.hostname,
				origin,
				cookie: pending ?? `${GUEST_COOKIE}=${token}`,
				...(body && { "x-space-guest": token === reader ? "one" : "two" }),
				"cf-connecting-ip": "192.0.2.1",
				...headers,
			},
			body,
		});
		// Preserve the target as received, even if Request's constructor already normalized it.
		Object.defineProperty(request, "url", { value: origin + path });
		return route.handle(request);
	};
}

test("forwarded HTTP redirects only allowed guest GETs, before sign-in or cookies", async () => {
	const call = door();
	const http = {
		"x-forwarded-proto": "http",
		"x-forwarded-host": "foreign.example.test",
	};
	const get = (path: string, headers = http) =>
		call(path, "", undefined, undefined, headers);
	for (const path of [
		"/",
		"/login?next=%2F%3Fa%3D1&n=2",
		"/auth/callback?state=abc%2Bdef",
	]) {
		const reply = await get(path);
		expect(reply.status).toBe(308);
		expect(reply.headers.get("location")).toBe(origin + path);
		expect(reply.headers.has("set-cookie")).toBeFalse();
		expect(reply.headers.get("cache-control")).toBe("no-store");
		expect(reply.headers.get("content-security-policy")).toContain(
			"frame-ancestors 'none'",
		);
		expect(reply.body).toBeNull();
	}
	expect(
		(
			await call("/", "", undefined, undefined, {
				...http,
				host: "foreign.example.test",
			})
		).status,
	).toBe(404);
	expect((await get("/not-a-route")).status).toBe(404);
	expect((await get("//foreign.example.test/login")).status).toBe(404);
	const post = await call(
		`${space}/records`,
		reader,
		new Blob([]).stream(),
		undefined,
		http,
	);
	expect(post.status).toBe(404);
	expect(post.headers.has("location")).toBeFalse();
	expect(
		(await get("/", { ...http, "x-forwarded-proto": "https" })).status,
	).toBe(200);
	expect((await call("/")).status).toBe(200);
});

for (const [who, token] of [
	["a stranger", newToken()],
	["one guest", reader],
] as const) {
	test(`eight stalled bodies from ${who} leave the sign-in page and another guest free`, async () => {
		const call = door();
		const close: (() => void)[] = [];
		const bodies = Array.from(
			{ length: 8 },
			() =>
				new ReadableStream<Uint8Array>({
					start(controller) {
						close.push(() => controller.close());
					},
				}),
		);
		const posts = bodies.map((body) => call(`${space}/records`, token, body));
		let timeout: ReturnType<typeof setTimeout> | undefined;
		try {
			const result = await Promise.race([
				Promise.all([call("/"), call("/api/me", other)]).then((rs) =>
					rs.map((r) => r.status),
				),
				new Promise((resolve) => {
					timeout = setTimeout(() => resolve("blocked"), 1000);
				}),
			]);
			expect(result).toEqual([200, 200]);
			expect(bodies.filter((stream) => stream.locked)).toHaveLength(
				token === reader ? 2 : 0,
			);
		} finally {
			clearTimeout(timeout);
			for (const finish of close) finish();
			await Promise.all(posts);
		}
	});
}

test("a stalled body is cancelled after five seconds", async () => {
	let cancelled = false;
	const body = new ReadableStream<Uint8Array>({
		cancel() {
			cancelled = true;
		},
	});
	const start = performance.now();
	expect((await door()(`${space}/records`, reader, body)).status).toBe(408);
	expect(cancelled).toBeTrue();
	expect(performance.now() - start).toBeLessThan(7000);
}, 15000);

test("a thousand login starts do not evict an open state, and it is spent only once", async () => {
	const call = door();
	const fake = await pretendGoogle(options.clientId);
	try {
		const { path, cookie } = fake.authorize(await call("/login"), {
			sub: "one",
		});
		for (let i = 0; i < 1000; i++)
			expect((await call("/login")).status).toBe(303);
		const finish = () => call(path, "", undefined, cookie);
		expect(
			(await Promise.all([finish(), finish()])).map((r) => r.status).sort(),
		).toEqual([303, 403]);
		expect(fake.fixture.exchanges).toBe(1);
	} finally {
		fake.stop();
	}
});

test("opening a Space and three frames together waits for the reader's own slots", async () => {
	const release = Promise.withResolvers<void>();
	let active = 0;
	let peak = 0;
	const call = door(async (seat) => {
		if (seat.id === "one") {
			peak = Math.max(peak, ++active);
			await release.promise;
			active--;
		}
		return new Response();
	});
	const opening = [
		"/api/me",
		"/api/spaces",
		space,
		`${space}/data`,
		frame,
		frame,
		frame,
	].map((p) => call(p, reader));
	try {
		await Bun.sleep(0);
		expect((await call("/api/spaces", other)).status).toBe(200);
	} finally {
		release.resolve();
	}
	expect((await Promise.all(opening)).map((r) => r.status)).toEqual(
		Array(7).fill(200),
	);
	expect(peak).toBe(2);
});

test("a stale tab can restart sign-in without clearing the newer tab's cookie", async () => {
	const call = door();
	const fake = await pretendGoogle(options.clientId);
	try {
		const a = fake.authorize(await call("/login"), { sub: "one" });
		const b = fake.authorize(await call("/login"), { sub: "one" });
		const stale = await call(a.path, "", undefined, b.cookie);
		const text = await stale.text();
		expect(stale.headers.getSetCookie()).toEqual([]);
		expect(text).toContain(entryWords.restart);
		expect(text).toContain('href="/login"');
		expect(text).not.toContain(entryWords.refused);
		expect(fake.fixture.exchanges).toBe(0);
		expect((await call(b.path, "", undefined, b.cookie)).status).toBe(303);
	} finally {
		fake.stop();
	}
});

test("a sixth sign-in gets the same away page and a real wait, without touching any cookie", async () => {
	const call = door();
	const fake = await pretendGoogle(options.clientId);
	try {
		const finish = async (sub: string) => {
			const { path, cookie } = fake.authorize(await call("/login"), { sub });
			return call(path, "", undefined, cookie);
		};
		for (let i = 0; i < 5; i++) expect((await finish("one")).status).toBe(303);
		const pages: string[] = [];
		for (const sub of ["one", "unknown"]) {
			const response = await finish(sub);
			expect(response.status).toBe(429);
			const retry = Number(response.headers.get("retry-after"));
			expect(retry).toBeGreaterThan(55);
			expect(retry).toBeLessThanOrEqual(60);
			expect(response.headers.getSetCookie()).toEqual([]);
			pages.push(await response.text());
		}
		expect(pages[0]).toContain(entryWords.away);
		expect(pages[1]).toBe(pages[0]);
		expect(fake.fixture.exchanges).toBe(5);
	} finally {
		fake.stop();
	}
});

test("the door refuses nonliteral paths but leaves query parameters alone", async () => {
	const call = door();
	const paths = [
		"/x/../api/me",
		"/app/%2e%2E/api/me",
		"/app/.%2E/api/me",
		"/./api/me",
		"/api\\me",
		"//api/me",
		"/api//me",
		"/api%2Fme",
		"/api/m\te",
	];
	expect(
		await Promise.all(
			paths.map(async (path) => (await call(path, reader)).status),
		),
	).toEqual(paths.map(() => 404));
	expect((await call("/api/me?x=%2f%2e//", reader)).status).toBe(200);
});

test("missing and incomplete guest builds stop startup with the guest folder and build command", () => {
	const root = mkdtempSync(join(tmpdir(), "guest-page-"));
	const assetDir = join(root, "dist");
	const guest = join(root, "dist-guest");
	mkdirSync(assetDir);
	type Setup = Parameters<typeof guestEntry>;
	type App = NonNullable<Setup[2]>;
	const start = () =>
		guestEntry(
			partial<Setup[0]>({
				assetDir,
				listener: "main",
				spaces: { guests: options, sources: {} },
			}),
			partial<Setup[1]>({
				listener: (id) => ({ socketPath: join(root, id) }),
				logger: silentLogger(),
				database: () => partial<ReturnType<Setup[1]["database"]>>({}),
			}),
			partial<App>({ spaces: partial<NonNullable<App["spaces"]>>({}) }),
		);
	try {
		const message = /dist-guest.*bun run build/;
		expect(start).toThrow(message);
		mkdirSync(guest);
		expect(start).toThrow(message);
		writeFileSync(
			join(guest, "index.html"),
			'<script src="/assets/entry.js"></script>',
		);
		expect(start).toThrow(message);
		writeFileSync(join(guest, "theme-init.js"), "'theme';");
		mkdirSync(join(guest, "assets"));
		writeFileSync(join(guest, "assets", "chunk.js"), "'chunk';");
		expect(start).toThrow(message);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
