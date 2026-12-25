import { afterAll, beforeAll, expect, test } from "bun:test";
import { oidcProvider } from "pi-roundtable/kit";
import { describeDb } from "pi-roundtable/testing";
import { balcony, balconyCode, POTS } from "../scripts/fixture-balcony.ts";
import { POCKET_RULES, ROUTES, SPACE_RULES } from "./authz.ts";
import type { GuestMe } from "./guests/api-types.ts";
import {
	GUEST_COOKIE,
	newToken,
	sessionCookie,
	tokenHash,
} from "./guests/sessions.ts";
import { entryWords } from "./i18n/zh-tw-guests.ts";
import type { SpaceData, SpacesView } from "./space/api-types.ts";
import { health, healthHost } from "./space/example/health.ts";
import { frameDocument } from "./space/frame/document.ts";
import type { TrialStart } from "./space/frame/trial-server.ts";
import { sweepGuests } from "./space/guests/session-store.ts";
import { bindGuest } from "./space/guests/store.ts";
import type { GuestInvited } from "./space/share-types.ts";
import { until } from "./testing/app-fixture.ts";
import { cookies, pretendGoogle } from "./testing/guest-provider.ts";
import {
	entry,
	OWNER,
	type SpaceHost,
	spaceHost,
	watch,
} from "./testing/space-host.ts";
import { seedCode, seedSources, seedSpace } from "./testing/space-seed.ts";

const guests = {
	hostname: "shared.example.test",
	clientId: "guest-client",
	clientSecret: "example-secret",
	listener: "guests",
	ownerName: "A & B",
	owners: ["owner@example.test"],
	ownerSubs: ["excluded-owner"],
};
const origin = `https://${guests.hostname}`;
const uuid = crypto.randomUUID();

describeDb("the separate guest listener", () => {
	let host: SpaceHost;
	beforeAll(async () => {
		host = await spaceHost({ spaces: { sources: [watch], guests } });
	}, 30000);
	afterAll(async () => host?.stop());
	const call = async (
		path: string,
		method = "GET",
		headers: Record<string, string> = {},
		body?: string,
	) => {
		const handler = host.guestRoute;
		if (!handler) throw new Error("no guest listener");
		return handler.handle(
			new Request(origin + path, {
				method,
				headers: { host: guests.hostname, origin, ...headers },
				...(body !== undefined && { body }),
			}),
		);
	};
	test("one root, no upgrade, private headers and no script or app on either signed-out page", async () => {
		expect(host.guestRoute?.maxRequestBodyBytes).toBe(65536);
		expect(host.guestRoute?.path).toEqual({ prefix: "/" });
		expect(host.guestRoute?.websocket).toBeUndefined();
		for (const [ua, words] of [
			["Safari", entryWords.login],
			["Mobile Line/14.0", entryWords.browser],
		] as const) {
			const response = await call("/?openExternalBrowser=1", "GET", {
				"user-agent": ua,
			});
			expect(response.status).toBe(200);
			const page = await response.text();
			expect(page).toContain(words);
			expect(page).toContain("A &amp; B");
			expect(page).not.toContain("<script");
			for (const [name, value] of Object.entries({
				"cache-control": "no-store",
				"x-robots-tag": "noindex",
				"referrer-policy": "same-origin",
				"x-content-type-options": "nosniff",
				"cross-origin-resource-policy": "same-origin",
				"cross-origin-opener-policy": "same-origin",
			}))
				expect(response.headers.get(name)).toBe(value);
			expect(response.headers.get("content-security-policy")).toContain(
				"frame-ancestors 'none'",
			);
			expect(response.headers.has("strict-transport-security")).toBeTrue();
		}
	});
	const seed = () =>
		seedSpace(host.sql, { team: host.team, owner: OWNER, defs: [balcony] });
	const invite = async (id: string, address: string) =>
		(
			await host.ok<GuestInvited>(
				host.request(`/${id}/guests`, "POST", {
					requestId: crypto.randomUUID(),
					address,
				}),
			)
		).person.id;
	const end = async (id: string) =>
		host.ok(
			host.request(`/guests/${id}`, "DELETE", {
				requestId: crypto.randomUUID(),
			}),
		);
	async function session(id: string, sub: string) {
		const { sql, team } = host;
		const email = `${sub}@example.test`;
		const person = await invite(id, email);
		const token = newToken();
		const hash = tokenHash(token);
		await sql.begin(async (tx) => {
			const bound = await bindGuest(tx, team, guests, {
				sub,
				email,
				name: "Reader",
				hd: "example.test",
				email_verified: true,
			});
			if (bound?.id !== person) throw new Error("test guest not bound");
			await tx`INSERT INTO web_space_guest_sessions(team_id,guest_id,id_hash,address) VALUES(${team},${person},${hash},${email})`;
		});
		return { person, hash, cookie: `${GUEST_COOKIE}=${token}` };
	}
	test("a guest cover uses only the first shared page and matches its visible answers", async () => {
		const whose = { team: host.team, owner: OWNER };
		const id = await seedSpace(host.sql, { ...whose, defs: [health] });
		await seed();
		await seedSources(host.sql, whose, healthHost.sources ?? {});
		const { person, cookie } = await session(id, crypto.randomUUID());
		const headers = { cookie, "x-space-guest": person };
		const { spaces } = (await (
			await call("/api/spaces", "GET", headers)
		).json()) as SpacesView;
		expect(spaces.map((card) => card.id)).toEqual([id]);
		const { answers } = (await (
			await call(`/api/spaces/${id}/data`, "GET", headers)
		).json()) as SpaceData;
		const { sleep_last: lead, sleep_7: chart } = answers;
		if (!lead || !chart) throw new Error("Missing shared answers");
		expect(lead.name).toBeTruthy();
		expect(chart.rows.length).toBeGreaterThan(0);
		expect(spaces[0]?.cover).toEqual({
			lead: {
				name: lead.name,
				text: lead.text,
				when: lead.when,
				...(lead.unit !== undefined && { unit: lead.unit }),
			},
			bars: chart.rows.flatMap((row) => row.value ?? []),
			list: null,
		});
	});
	test("the app's routes and other methods, hosts and frame destinations are not here", async () => {
		const closed = async (response: Response) => {
			expect(response.status).toBe(404);
			expect(await response.text()).toBe("");
		};
		for (const path of [
			"//api/me",
			"/api//me",
			"/%61pi/me",
			"/api/m%65",
			"/api%2fme",
			"/api/me/",
			"/app/",
			"/mcp/",
			"/manifest.webmanifest",
			"/sw.js",
			"/theme-init.js",
			"/assets/app.js",
			"/api/spaces/frame-test/1/1/arrived",
		])
			await closed(await call(path));
		const rejected: Record<string, string>[] = [
			{ host: "other.example.test" },
			{ upgrade: "websocket" },
			{ "sec-fetch-dest": "iframe" },
			{ "sec-fetch-dest": "object" },
		];
		for (const headers of rejected)
			await closed(await call("/", "GET", headers));
		for (const method of ["HEAD", "OPTIONS", "PATCH", "PUT", "DELETE", "POST"])
			await closed(await call("/api/me", method));
		const id = await seed();
		const active = await session(id, "active");
		const ended = await session(id, "ended");
		await end(ended.person);
		for (const cookie of [
			"",
			"__Secure-rt_session=owner; actor=owner",
			active.cookie,
			ended.cookie,
		]) {
			for (const rule of [...ROUTES, ...POCKET_RULES, ...SPACE_RULES]) {
				const path =
					"/" +
					rule.path
						.split("/")
						.map((p) =>
							p === ":hash"
								? "a".repeat(64)
								: p.startsWith(":") || p === "**"
									? uuid
									: p,
						)
						.join("/");
				for (const method of rule.methods === "*"
					? ["GET", "POST", "DELETE", "PUT", "PATCH"]
					: rule.methods) {
					const response = await call(path, method, {
						cookie,
						"x-space-guest": active.person,
					});
					const allowed =
						SPACE_RULES.includes(rule) &&
						rule.who === "V" &&
						!path.endsWith("/arrived");
					if (!allowed) await closed(response);
					else if (cookie !== active.cookie) expect(response.status).toBe(401);
					else
						expect(response.status).toBe(
							path === "/api/spaces" || path === "/api/spaces/frame-test"
								? 200
								: 404,
						);
				}
			}
		}
	});
	test("guest and owner preview are byte-identical, including custom rows; writes and trials are narrowly bounded", async () => {
		const space = await seed();
		const hash = await seedCode(
			host.sql,
			{ team: host.team, owner: OWNER },
			balconyCode,
		);
		const { person, cookie } = await session(space, "reader");
		const other = await session(space, "second");
		const ask = (path: string, method = "GET", body?: string) =>
			call(
				`/api/spaces/${space}${path}`,
				method,
				{ cookie, "x-space-guest": person },
				body,
			);
		const body = JSON.stringify(
			entry({ pot: POTS[0], litres: 3, note: "Mint" }, "water"),
		);
		for (const wrong of ["", "null", "https://app.example.test", `${origin}/`])
			expect(
				(
					await call(
						`/api/spaces/${space}/records`,
						"POST",
						{ origin: wrong, cookie },
						body,
					)
				).status,
			).toBe(404);
		expect((await ask("/records", "POST", "x".repeat(65537))).status).toBe(413);
		expect(
			(
				await call(
					`/api/spaces/${space}/records`,
					"POST",
					{ cookie: other.cookie, "x-space-guest": other.person },
					body,
				)
			).status,
		).toBe(200);
		for (const suffix of ["", "/data"]) {
			const preview = await host.request(`/${space}/seen${suffix}`);
			const actual = await ask(suffix);
			expect(actual.status).toBe(200);
			const text = await actual.text();
			expect(text === (await preview.text())).toBeTrue();
			expect(
				text.includes("Reader") ||
					text.includes("@") ||
					text.includes(other.person),
			).toBeFalse();
		}
		const data = (await (await ask("/data")).json()) as {
			answers: { waters: { rows: object[] } };
		};
		expect(data.answers.waters.rows[0]).toMatchObject({ version: null });
		expect(data.answers.waters.rows[0]).not.toHaveProperty("by");
		expect(
			(await ask("/records", "POST", JSON.stringify(entry({ kg: 80 }, "kg"))))
				.status,
		).toBe(409);
		expect((await ask("/records", "POST", body)).status).toBe(200);
		const frame = await call(`/api/spaces/${space}/frame/${hash}`, "GET", {
			cookie,
			"sec-fetch-dest": "iframe",
		});
		const expected = frameDocument(balconyCode);
		expect(await frame.text()).toBe(expected.body);
		expect(Object.fromEntries(frame.headers)).toEqual(expected.headers);
		const start = (await (
			await call("/api/spaces/frame-test", "POST", {
				cookie,
				"x-space-guest": person,
			})
		).json()) as TrialStart;
		const trial = `/api/spaces/frame-test/${start.test}`;
		const url = `${trial}/${start.rounds[0]?.control}`;
		expect((await call(url, "GET", { cookie: other.cookie })).status).toBe(404);
		expect(
			(await call(url, "GET", { cookie, "sec-fetch-dest": "iframe" })).status,
		).toBe(200);
		expect((await call(`${url}/arrived`)).status).toBe(404);
		expect(
			await (
				await call(trial, "DELETE", { cookie, "x-space-guest": person })
			).json(),
		).toMatchObject({
			rounds: [{ control: true }, { control: false }, { control: false }],
		});
		await host.ok(
			host.request(`/${space}/shares/${person}`, "DELETE", {
				requestId: crypto.randomUUID(),
			}),
		);
		expect((await ask("")).status).toBe(404);
		expect(await (await call("/api/spaces", "GET", { cookie })).json()).toEqual(
			{ spaces: [], archived: 0 },
		);
	});
	test("the owner's status, the account link and the share all remain conditions of access", async () => {
		const id = await seed();
		const sub = crypto.randomUUID();
		const { cookie } = await session(id, sub);
		const provider = oidcProvider("https://accounts.google.com");
		const space = () => call(`/api/spaces/${id}`, "GET", { cookie });
		expect((await space()).status).toBe(200);
		try {
			await host.sql`UPDATE principals SET disabled_at=now() WHERE id=${OWNER}`;
			expect((await space()).status).toBe(404);
			expect(
				await (await call("/api/spaces", "GET", { cookie })).json(),
			).toEqual({ spaces: [], archived: 0 });
		} finally {
			await host.sql`UPDATE principals SET disabled_at=NULL WHERE id=${OWNER}`;
		}
		expect((await space()).status).toBe(200);
		try {
			await host.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES(${provider},${sub},${OWNER},'cli')`;
			expect((await space()).status).toBe(401);
			expect((await call("/api/me", "GET", { cookie })).status).toBe(401);
		} finally {
			await host.sql`DELETE FROM principal_identities WHERE provider=${provider} AND subject=${sub}`;
		}
	});
	test("a Google account linked to the owner while an entry waits cannot commit it", async () => {
		const id = await seed();
		const sub = crypto.randomUUID();
		const { cookie, person } = await session(id, sub);
		const provider = oidcProvider("https://accounts.google.com");
		const act = entry({ pot: POTS[0], litres: 3, note: "Mint" }, "water");
		let pending: Promise<Response> | undefined;
		try {
			await host.sql.begin(async (tx) => {
				const [{ pid }] =
					await tx`SELECT pg_backend_pid() AS pid FROM web_spaces WHERE id=${id} FOR UPDATE`;
				pending = call(
					`/api/spaces/${id}/records`,
					"POST",
					{ cookie, "x-space-guest": person },
					JSON.stringify(act),
				);
				await until(
					async () =>
						(
							await host.sql`SELECT 1 FROM pg_stat_activity WHERE ${pid}=ANY(pg_blocking_pids(pid))`
						)[0],
				);
				await tx`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES(${provider},${sub},${OWNER},'cli')`;
			});
			expect((await pending)?.status).toBe(401);
			expect(
				(await host.sql`SELECT 1 FROM web_space_records WHERE by_id=${person}`)
					.length,
			).toBe(0);
			expect(
				(
					await host.sql`SELECT 1 FROM web_space_receipts WHERE person_id=${person}`
				).length,
			).toBe(0);
		} finally {
			await pending;
			await host.sql`DELETE FROM principal_identities WHERE provider=${provider} AND subject=${sub}`;
		}
	});
	for (const code of ["ended", "expired"])
		test(`a stale tab cannot consume another guest's ${code} notice or clear the cookie`, async () => {
			const space = await seed();
			const a = await session(space, crypto.randomUUID());
			const b = await session(space, crypto.randomUUID());
			if (code === "ended") await end(b.person);
			else
				await host.sql`UPDATE web_space_guest_sessions SET expires_at=now() WHERE id_hash=${b.hash}`;
			for (const [path, method] of [
				[`/api/spaces/${space}/records`, "POST"],
				["/api/spaces", "GET"],
				["/api/me", "GET"],
				["/auth/logout", "POST"],
			] as const) {
				const stale = await call(path, method, {
					cookie: b.cookie,
					"x-space-guest": a.person,
				});
				expect(stale.status).toBe(401);
				expect(await stale.json()).toEqual({ code: "signed_out" });
				expect(stale.headers.has("set-cookie")).toBeFalse();
			}
			const own = await call("/api/spaces", "GET", {
				cookie: b.cookie,
				"x-space-guest": b.person,
			});
			expect(own.status).toBe(401);
			expect(await own.json()).toMatchObject({
				code,
				...(code === "ended" && { id: b.person }),
			});
		});
	test("opening after revocation can load the guest page and files before me consumes the ending", async () => {
		const space = await seed();
		const b = await session(space, crypto.randomUUID());
		await end(b.person);
		const headers = { cookie: b.cookie };
		expect(await (await call("/", "GET", headers)).text()).toBe(
			"<html>shared spaces</html>",
		);
		for (const path of ["/theme-init.js", "/assets/entry.js"])
			expect((await call(path, "GET", headers)).status).toBe(200);
		const me = await call("/api/me", "GET", headers);
		expect(me.status).toBe(401);
		expect(await me.json()).toMatchObject({
			code: "ended",
			id: b.person,
			ownerName: guests.ownerName,
		});
		expect(await (await call("/api/me", "GET", headers)).json()).toEqual({
			code: "signed_out",
		});
	});
	test("the cookie lasts seven days beyond the thirty-day session", () => {
		expect(sessionCookie(newToken())).toContain(`Max-Age=${37 * 86400}`);
		expect(sessionCookie()).toContain("Max-Age=0");
	});
	test("the expiry grace week retains an explanation, not access", async () => {
		const space = await seed();
		const { cookie, hash } = await session(space, crypto.randomUUID());
		const [{ seconds }] =
			await host.sql`SELECT extract(epoch from expires_at-made_at)::int as seconds FROM web_space_guest_sessions WHERE id_hash=${hash}`;
		expect(seconds).toBe(30 * 86400);
		await host.sql`UPDATE web_space_guest_sessions SET expires_at=now()-interval '6 days' WHERE id_hash=${hash}`;
		await sweepGuests(host.sql, host.team);
		const denied = await call("/api/spaces", "GET", { cookie });
		expect(denied.status).toBe(401);
		expect(await denied.json()).toEqual({ code: "expired" });
		await host.sql`UPDATE web_space_guest_sessions SET expires_at=now()-interval '8 days' WHERE id_hash=${hash}`;
		await sweepGuests(host.sql, host.team);
		expect(await (await call("/api/me", "GET", { cookie })).json()).toEqual({
			code: "signed_out",
		});
	});
	test("a revoked cookie hears ended exactly once, an expired one hears expired, no other cookie learns either", async () => {
		const space = await seed();
		const revoked = await session(space, "revoked");
		const expired = await session(space, "expired");
		await host.sql`UPDATE web_space_guest_sessions SET expires_at=now() WHERE id_hash=${expired.hash}`;
		await end(revoked.person);
		const why = async (cookie: string) => {
			const response = await call("/api/me", "GET", { cookie });
			expect(response.status).toBe(401);
			return ((await response.json()) as { code: string }).code;
		};
		expect(await why("unknown")).toBe("signed_out");
		expect(await why(expired.cookie)).toBe("expired");
		expect(
			(await Promise.all([why(revoked.cookie), why(revoked.cookie)])).sort(),
		).toEqual(["ended", "signed_out"]);
		expect(await why(revoked.cookie)).toBe("signed_out");
	});
	test("Google discovery is lazy, one-time PKCE and nonce; owner by address, subject or link and an uninvited account all stay out", async () => {
		const space = await seed();
		const email = "invited@example.test";
		const id = await invite(space, email);
		const fake = await pretendGoogle(guests.clientId);
		const provider = oidcProvider("https://accounts.google.com");
		const linked = crypto.randomUUID();
		const claims = {
			email,
			sub: "invited-sub",
			email_verified: true,
			hd: "example.test",
			name: "First reader",
		};
		const callback = (
			{ path, cookie }: { path: string; cookie: string },
			ip = "one",
		) => call(path, "GET", { cookie, "cf-connecting-ip": ip });
		const begin = async (given: Record<string, unknown>) =>
			fake.authorize(await call("/login"), given);
		try {
			await host.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES(${provider},${linked},${OWNER},'cli')`;
			const [first, second] = await Promise.all([begin(claims), begin(claims)]);
			expect(fake.fixture.discoveries).toBe(1);
			expect(first.url.searchParams.get("prompt")).toBe("select_account");
			expect(first.url.searchParams.get("redirect_uri")).toBe(
				`${origin}/auth/callback`,
			);
			expect((await callback({ ...first, cookie: second.cookie })).status).toBe(
				403,
			);
			expect(fake.fixture.exchanges).toBe(0);
			for (const change of [
				{ email: "owner@example.test" },
				{ sub: "excluded-owner" },
				{ sub: linked },
				{ email: "other@example.test" },
				{ email_verified: false },
			]) {
				const denied = await callback(
					await begin({ ...claims, ...change }),
					"two",
				);
				expect(denied.status).toBe(403);
				expect((await denied.text()).includes(entryWords.another)).toBeTrue();
			}
			fake.fixture.wrongNonce = true;
			expect((await callback(await begin(claims))).status).not.toBe(303);
			fake.fixture.wrongNonce = false;
			const signed = await callback(first);
			expect(signed.status).toBe(303);
			expect(fake.fixture.proof).toBeTrue();
			const cookie = cookies(signed);
			const before = fake.fixture.exchanges;
			expect((await callback(first)).status).toBe(403);
			expect(fake.fixture.exchanges).toBe(before);
			const secondCookie = cookies(await callback(second));
			const me = (await (
				await call("/api/me", "GET", { cookie })
			).json()) as GuestMe;
			expect(me.id).toBe(id);
			expect(me.name).toBe("First reader");
			expect(
				Math.abs(Date.parse(me.expiresAt) - Date.now() - 30 * 86400000),
			).toBeLessThan(10000);
			for (const path of [
				"/",
				"/theme-init.js",
				"/assets/entry.js",
				"/icons/192.png",
				"/icons/mark.svg",
			])
				expect((await call(path, "GET", { cookie })).status).toBe(200);
			expect(await (await call("/", "GET", { cookie })).text()).toBe(
				"<html>shared spaces</html>",
			);
			expect(
				(await call("/assets/entry.js", "GET", { cookie })).headers.get(
					"cache-control",
				),
			).toBe("private, immutable");
			expect(
				(await call("/auth/logout", "POST", { cookie, origin: "null" })).status,
			).toBe(404);
			expect(
				(await call("/auth/logout", "POST", { cookie, "x-space-guest": me.id }))
					.status,
			).toBe(200);
			expect((await call("/api/me", "GET", { cookie })).status).toBe(401);
			expect(
				(await call("/api/me", "GET", { cookie: secondCookie })).status,
			).toBe(200);
			const ended = await session(space, "matrix");
			await end(ended.person);
			const hash = await seedCode(
				host.sql,
				{ team: host.team, owner: OWNER },
				balconyCode,
			);
			const at = `/api/spaces/${space}`;
			const testAt = `/api/spaces/frame-test/${uuid}`;
			const owner = "__Secure-rt_session=owner; actor=owner";
			for (const current of ["", owner, ended.cookie, secondCookie]) {
				const active = current === secondCookie;
				const matrix: [string, string, number, number][] = [
					["GET", "/", 200, 200],
					["GET", "/login", 303, 303],
					["GET", "/auth/callback", 403, 403],
					["GET", "/icons/192.png", 200, 200],
					["GET", "/icons/mark.svg", 200, 200],
					["GET", `${testAt}/${uuid}/arrived`, 404, 404],
					[
						"GET",
						"/assets/entry.js",
						current === ended.cookie ? 200 : 404,
						200,
					],
					["GET", "/theme-init.js", current === ended.cookie ? 200 : 404, 200],
					["GET", "/api/me", 401, 200],
					["GET", "/api/spaces", 401, 200],
					["GET", at, 401, 200],
					["GET", `${at}/data`, 401, 200],
					["POST", `${at}/records`, 401, 400],
					["GET", `${at}/frame/${hash}`, 401, 200],
					["POST", "/api/spaces/frame-test", 401, 200],
					["DELETE", testAt, 401, 404],
					["GET", `${testAt}/${uuid}`, 401, 404],
					["POST", "/auth/logout", 401, 200],
				];
				for (const [method, path, outside, inside] of matrix) {
					if (method !== "GET")
						expect(
							(await call(path, method, { cookie: current, origin: "null" }))
								.status,
						).toBe(404);
					const result = await call(path, method, {
						cookie: current,
						...(method !== "GET" && { "x-space-guest": me.id }),
					});
					expect([method, path, result.status]).toEqual([
						method,
						path,
						active ? inside : outside,
					]);
				}
			}
			const log = JSON.stringify(host.log);
			for (const value of [
				email,
				claims.sub,
				linked,
				guests.clientSecret,
				cookie,
			])
				expect(log.includes(value)).toBeFalse();
			expect(
				(await host.sql`SELECT 1 FROM principals WHERE id=${id}`).length,
			).toBe(0);
		} finally {
			fake.stop();
			await host.sql`DELETE FROM principal_identities WHERE provider=${provider} AND subject=${linked}`;
		}
	});
});
