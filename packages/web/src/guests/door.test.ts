import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { POCKET_RULES, ROUTES, SPACE_RULES } from "../authz.ts";
import { type SpaceHost, spaceHost, watch } from "../testing/space-host.ts";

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
			["Safari", "使用 Google 帳號登入"],
			["Mobile Line/14.0", "請換到瀏覽器打開"],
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
		for (const headers of [
			{ host: "other.example.test" },
			{ upgrade: "websocket" },
			{ "sec-fetch-dest": "iframe" },
			{ "sec-fetch-dest": "object" },
		] as const)
			await closed(await call("/", "GET", headers));
		for (const method of ["HEAD", "OPTIONS", "PATCH", "PUT", "DELETE", "POST"])
			await closed(await call("/api/me", method));
		for (const cookie of ["", "__Secure-rt_session=owner; actor=owner"]) {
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
					const response = await call(path, method, { cookie });
					const allowed =
						SPACE_RULES.includes(rule) &&
						rule.who === "V" &&
						!path.endsWith("/arrived");
					if (allowed) expect(response.status).toBe(401);
					else await closed(response);
				}
			}
		}
	});
});
