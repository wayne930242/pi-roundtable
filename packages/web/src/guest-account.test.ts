import { expect, test } from "bun:test";
import { silentLogger } from "pi-roundtable/testing";
import { guestListener } from "./guests/door.ts";
import { GUEST_COOKIE, newToken } from "./guests/sessions.ts";

function fixture(hold?: Promise<void>, bytes = new Uint8Array([1])) {
	const hostname = "shared.example.test";
	const origin = `https://${hostname}`;
	const calls: string[] = [];
	const route = guestListener({
		options: {
			hostname,
			listener: "guests",
			clientId: "guest-client",
			clientSecret: "example-secret",
			owners: [],
			ownerName: "Sam",
		},
		key: Buffer.alloc(32),
		assets: new Map([
			["assets/page.js", { body: bytes, type: "text/javascript" }],
		]),
		logger: silentLogger(),
		presentation: { timeZone: "UTC", locale: "zh-TW", look: "modern" },
		desk: {
			arrived() {},
			async signIn() {
				return true;
			},
			async session(hash) {
				return {
					id: "guest:two",
					team: "t",
					hash,
					name: "Two",
					address: "two@example.test",
					expiresAt: new Date(Date.now() + 60000).toISOString(),
				};
			},
			async logout() {
				calls.push("logout");
			},
			async serve(_, ask) {
				calls.push(ask.kind);
				await hold;
				return Response.json({});
			},
		},
	});
	const cookie = `${GUEST_COOKIE}=${newToken()}`;
	const call = async (
		path: string,
		method = "GET",
		id?: string,
		body?: ReadableStream<Uint8Array>,
	) =>
		route.handle(
			new Request(origin + path, {
				method,
				body,
				headers: {
					origin,
					host: hostname,
					cookie,
					...(id && { "x-space-guest": id }),
				},
			}),
		);
	return { call, calls };
}

test("the listener snapshots each asset once and reuses it even with unread responses", async () => {
	const bytes = new Uint8Array([65]);
	const { call } = fixture(undefined, bytes);
	const first = await call("/assets/page.js");
	bytes[0] = 66;
	const second = await call("/assets/page.js");
	expect(await first.text()).toBe("A");
	expect(await second.text()).toBe("A");
});

for (const id of ["guest:one", undefined])
	test(`a stale tab (${id ?? "unmarked"}) cannot send a draft or sign out as the next guest`, async () => {
		const { calls, call } = fixture();
		for (const [path, method] of [
			["/api/spaces", "GET"],
			[`/api/spaces/${crypto.randomUUID()}/records`, "POST"],
			["/api/spaces/frame-test", "POST"],
			[`/api/spaces/frame-test/${crypto.randomUUID()}`, "DELETE"],
			["/auth/logout", "POST"],
		] as const) {
			if (!id && method === "GET") continue;
			const response = await call(path, method, id);
			expect(response.status).toBe(401);
			expect(await response.json()).toEqual({ code: "signed_out" });
			expect(response.headers.getSetCookie()).toEqual([]);
		}
		expect(calls).toEqual([]);
		expect(await (await call("/api/me")).json()).toMatchObject({
			id: "guest:two",
		});
	});

test("static assets use no reader slots and a name mismatch is refused before the queue or body", async () => {
	const hold = Promise.withResolvers<void>();
	const { call } = fixture(hold.promise);
	const reads = Array.from({ length: 10 }, () =>
		call("/api/spaces", "GET", "guest:two"),
	);
	try {
		await Bun.sleep(0);
		expect((await call("/api/spaces")).status).toBe(429);
		expect((await call("/assets/page.js")).status).toBe(200);
		const body = new ReadableStream<Uint8Array>();
		expect(
			(
				await call(
					`/api/spaces/${crypto.randomUUID()}/records`,
					"POST",
					"guest:one",
					body,
				)
			).status,
		).toBe(401);
		expect(body.locked).toBeFalse();
	} finally {
		hold.resolve();
		await Promise.all(reads);
	}
});
