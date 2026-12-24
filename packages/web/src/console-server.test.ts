import { describe, expect, test } from "bun:test";
import type { ActorFacts } from "pi-roundtable";
import { recordingLogger } from "pi-roundtable/testing";
import type { AssetBundle } from "./assets.ts";
import { createAuthenticator } from "./auth/authenticator.ts";
import { ConsoleServer, type ConsoleServerOptions } from "./console-server.ts";
import { frameDocument } from "./space/frame/document.ts";
import { ORIGIN } from "./testing/fixtures.ts";
import { admit, admitAs, type RequestVerifier, refuse } from "./verifier.ts";
import type { Identified, Visitor } from "./visitors.ts";

const assets: AssetBundle = new Map([
	[
		"index.html",
		{ body: Buffer.from("<html>console</html>"), type: "text/html" },
	],
	[
		"chunk-abc.js",
		{ body: Buffer.from("console.log(1)"), type: "text/javascript" },
	],
]);

const OWNER: Visitor = {
	principal: { id: "owner", displayName: "Owner", disabled: false },
	tier: "owner",
	speakerId: "owner",
	roles: [],
};

function setup(
	verifier: RequestVerifier = () => admit(),
	coalesceMs?: number,
	identify: (
		actor: ActorFacts | undefined,
	) => Promise<Identified> = async () => ({
		visitor: OWNER,
	}),
	extra: Partial<ConsoleServerOptions> = {},
) {
	const listeners: (() => void)[] = [];
	const apiPaths: string[] = [];
	const visitors: Visitor[] = [];
	const recorder = recordingLogger();
	const server = new ConsoleServer({
		mount: "/console",
		assets,
		authenticator: createAuthenticator({
			auth: { mode: "verifier", verifier },
			identify,
			origin: ORIGIN,
			mount: "/console",
			title: "Console",
			logger: recorder.logger,
			dataDir: "unused",
			listener: { id: "public", address: undefined },
		}),
		api: {
			handle: async (_request, path, visitor) => {
				apiPaths.push(path);
				visitors.push(visitor);
				return Response.json({ ok: true });
			},
		},
		subscribe: (listener) => listeners.push(listener),
		logger: recorder.logger,
		...(coalesceMs === undefined ? {} : { coalesceMs }),
		...extra,
	});
	return { server, listeners, apiPaths, visitors, recorder };
}

const get = (server: ConsoleServer, path: string, init: RequestInit = {}) =>
	server.handle(new Request(`http://host${path}`, init));

describe("ConsoleServer", () => {
	test("registers an exact route for the mount and a prefix route under it, on the chosen listener", () => {
		const { server } = setup();
		expect(
			server.routes("admin").map(({ listener, path }) => ({ listener, path })),
		).toEqual([
			{ listener: "admin", path: { exact: "/console" } },
			{ listener: "admin", path: { prefix: "/console/" } },
		]);
	});

	test("asks the listener for the body limit of the owner app's uploads on the console's routes under the mount only", () => {
		const { server } = setup();
		expect(
			server
				.routes("admin", 150 * 1024 * 1024)
				.map(({ name, maxRequestBodyBytes }) => [name, maxRequestBodyBytes]),
		).toEqual([
			["web-console-redirect", undefined],
			["web-console", 150 * 1024 * 1024],
		]);
		expect(
			server.routes("admin").map((route) => route.maxRequestBodyBytes),
		).toEqual([undefined, undefined]);
	});

	test("the mount authenticates before redirecting to its slash", async () => {
		expect(
			(await get(setup(() => refuse("no")).server, "/console")).status,
		).toBe(403);
		const response = await get(setup().server, "/console");
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe("/console/");
	});

	test("everything under the mount is refused when the verifier refuses, and reaches no data", async () => {
		const { server, apiPaths, recorder } = setup(() => refuse("no assertion"));
		for (const path of [
			"/console/",
			"/console/chunk-abc.js",
			"/console/api/config",
			"/console/api/events",
		]) {
			const response = await get(server, path);
			expect(response.status).toBe(403);
			expect(await response.text()).toBe("Forbidden");
		}
		expect(apiPaths).toEqual([]);
		expect(recorder.lines[0]).toMatchObject({
			level: "warn",
			fields: { refusal: "no assertion" },
		});
	});

	test("someone the verifier admits but who is no owner is refused, and reaches no data", async () => {
		const actors: (ActorFacts | undefined)[] = [];
		const member: ActorFacts = { provider: "test", subject: "m", name: "M" };
		const { server, apiPaths, recorder } = setup(
			() => admitAs(member),
			undefined,
			async (actor) => {
				actors.push(actor);
				return { refusal: "principal m holds no owner role" };
			},
		);
		for (const path of [
			"/console",
			"/console/",
			"/console/chunk-abc.js",
			"/console/api/config",
			"/console/api/events",
		]) {
			const response = await get(server, path);
			expect(response.status).toBe(403);
			expect(await response.text()).toBe("Forbidden");
		}
		expect(apiPaths).toEqual([]);
		expect(actors).toEqual(Array(5).fill(member));
		expect(recorder.lines[0]).toMatchObject({
			level: "warn",
			fields: { refusal: "principal m holds no owner role" },
		});
	});

	test("an identity lookup that fails admits no one", async () => {
		const { server, apiPaths, recorder } = setup(undefined, undefined, () =>
			Promise.reject(new Error("database down")),
		);
		expect((await get(server, "/console/api/config")).status).toBe(403);
		expect(apiPaths).toEqual([]);
		expect(recorder.lines[0]?.fields.refusal).toBe("identity failed");
	});

	test("the API is told who the request comes from", async () => {
		const { server, visitors } = setup();
		await get(server, "/console/api/notes");
		expect(visitors).toEqual([OWNER]);
	});

	test("a verifier that throws or rejects admits no one", async () => {
		const throwing = setup(() => {
			throw new Error("keys unreachable");
		});
		expect((await get(throwing.server, "/console/")).status).toBe(403);
		const rejecting = setup(async () => {
			throw new Error("keys unreachable");
		});
		expect((await get(rejecting.server, "/console/api/config")).status).toBe(
			403,
		);
		expect(throwing.recorder.lines[0]?.fields.refusal).toBe("verifier failed");
	});

	test("serves the page with its security headers, assets, and the API once admitted", async () => {
		const { server, apiPaths } = setup();
		const page = await get(server, "/console/");
		expect(await page.text()).toBe("<html>console</html>");
		const csp = page.headers.get("content-security-policy") ?? "";
		expect(csp).toContain("frame-ancestors 'none'");
		expect(csp).toContain("default-src 'self'");
		expect(page.headers.get("x-content-type-options")).toBe("nosniff");
		expect(page.headers.get("referrer-policy")).toBe("same-origin");
		const script = await get(server, "/console/chunk-abc.js");
		expect(await script.text()).toBe("console.log(1)");
		expect(script.headers.get("cache-control")).toContain("immutable");
		expect(script.headers.get("x-content-type-options")).toBe("nosniff");
		await get(server, "/console/api/notes/3");
		expect(apiPaths).toEqual(["notes/3"]);
		const api = await get(server, "/console/api/config");
		expect(api.headers.get("x-content-type-options")).toBe("nosniff");
		expect(api.headers.get("referrer-policy")).toBe("same-origin");
	});

	test("unknown paths answer 404, and the page is not served for them", async () => {
		const { server } = setup();
		expect((await get(server, "/console/other")).status).toBe(404);
		expect((await get(server, "/console/../secret")).status).toBe(404);
		expect((await get(server, "/elsewhere")).status).toBe(404);
		expect((await get(server, "/console/index.html")).status).toBe(200);
	});

	test("a frame gets nothing from here but what is meant for one", async () => {
		const { server, apiPaths } = setup();
		const framed = async (path: string, dest: string) =>
			(await get(server, path, { headers: { "sec-fetch-dest": dest } })).status;
		for (const dest of ["iframe", "frame", "embed", "object"])
			for (const path of [
				"/console",
				"/console/",
				"/console/nowhere?words",
				"/console/chunk-abc.js",
				"/console/api/config",
				"/console/api/workspace/agents/file",
				"/console/api/workspace/a/b/raw",
				"/console/api/spaces/x/frame",
				"/console/api/spaces/x/data",
				"/console/api/%E0%A4%A",
			])
				expect([dest, path, await framed(path, dest)]).toEqual([
					dest,
					path,
					404,
				]);
		expect(apiPaths).toEqual([]);
		// The files pane shows a PDF in a frame; `x/frame/y` is a custom part's own document.
		expect(await framed("/console/api/workspace/agents/raw", "iframe")).toBe(
			200,
		);
		expect(apiPaths).toEqual(["workspace/agents/raw"]);
		for (const dest of ["document", "empty", "image", "script"])
			expect(await framed("/console/", dest)).toBe(200);
	});

	/** The owner app of a host with Spaces, which answers whatever is asked with `answer`. */
	const withSpaces = (
		verifier: RequestVerifier,
		answer: () => Response = () => new Response("the app's"),
	) => {
		const arrived: string[] = [];
		const made = setup(verifier, undefined, undefined, {
			app: {
				spaces: { arrived: (number: string) => arrived.push(number) },
				handle: async () => answer(),
				websocket: {} as NonNullable<ConsoleServerOptions["app"]>["websocket"],
			},
		});
		return { ...made, arrived };
	};

	test("a frame of the test of frames is counted before any login, and learns nothing", async () => {
		let asked = 0;
		const { server, arrived, recorder } = withSpaces(() => {
			asked += 1;
			return refuse("no assertion");
		});
		const test = crypto.randomUUID();
		const number = crypto.randomUUID();
		const path = `/console/api/spaces/frame-test/${test}/${number}/arrived`;
		const told = async (path: string, init?: RequestInit) => {
			const response = await get(server, path, init);
			return [
				response.status,
				Object.fromEntries(response.headers),
				await response.text(),
			];
		};
		const nowhere = await told("/console/api/spaces/nowhere");
		expect(asked).toBe(1);
		const iframe = { headers: { "sec-fetch-dest": "iframe" } };
		expect(await told(path, iframe)).toEqual(nowhere);
		expect(await told(path)).toEqual(nowhere);
		expect(arrived).toEqual([number, number]);
		expect(asked).toBe(1);
		for (const [other, method] of [
			[path, "POST"],
			[path, "HEAD"],
			[`${path}/x`, "GET"],
			[`${path}/`, "GET"],
			[path.replace("/arrived", ""), "GET"],
			[path.replace(number, "guarded"), "GET"],
			[path.replace("frame-test", "x"), "GET"],
		] as const)
			expect((await get(server, other, { method })).status).toBe(404);
		expect(arrived).toHaveLength(2);
		expect(asked).toBe(8);
		expect(JSON.stringify(recorder.lines)).not.toContain(number);

		// A host without Spaces has no such place, and says of it what it says of any other.
		const without = setup(() => refuse("no assertion")).server;
		expect((await get(without, path)).status).toBe(403);
	});

	test("a custom part is served with its own headers, and with no other", async () => {
		const { body, headers } = frameDocument({ html: "<p>1", css: "", js: "" });
		const { server } = withSpaces(
			() => admit(),
			() => new Response(body, { headers }),
		);
		// The one place of a frame that the table of routes knows today; every other goes the same way.
		const path = "/console/api/spaces/frame-test/x/y";
		const iframe = { headers: { "sec-fetch-dest": "iframe" } };
		const response = await get(server, path, iframe);
		expect(await response.text()).toHaveLength(body.length);
		expect(Object.fromEntries(response.headers)).toEqual(headers);
	});

	test("an answer keeps no other `referrer-policy` than the strictest, and says nothing of its type", async () => {
		const policyOf = async (own: string) => {
			const headers = { "referrer-policy": own, "x-content-type-options": "-" };
			const { server } = withSpaces(
				() => admit(),
				() => new Response("x", { headers }),
			);
			const answer = await get(server, "/console/api/spaces/frame-test/x/y");
			expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
			return answer.headers.get("referrer-policy");
		};
		expect(await policyOf("no-referrer")).toBe("no-referrer");
		for (const weaker of [
			"unsafe-url",
			"origin",
			"",
			"no-referrer, unsafe-url",
		])
			expect([weaker, await policyOf(weaker)]).toEqual([weaker, "same-origin"]);
	});

	test("a request that changes data must come from the console's own origin", async () => {
		const { server, apiPaths } = setup();
		const write = (origin: string | undefined, method = "POST") =>
			get(server, "/console/api/notes", {
				method,
				...(origin ? { headers: { origin } } : {}),
			});
		expect((await write(undefined)).status).toBe(403);
		expect((await write("https://evil.example.test")).status).toBe(403);
		expect((await write(ORIGIN.replace("https", "http"))).status).toBe(403);
		expect((await write("https://evil.example.test", "DELETE")).status).toBe(
			403,
		);
		expect((await write("https://evil.example.test", "PATCH")).status).toBe(
			403,
		);
		expect(apiPaths).toEqual([]);
		expect((await write(ORIGIN)).status).toBe(200);
		expect((await write(ORIGIN, "DELETE")).status).toBe(200);
		expect(apiPaths).toEqual(["notes", "notes"]);
	});

	test("the origin is checked after the verifier, so a foreign origin proves nothing to an unauthenticated client", async () => {
		const { server, recorder } = setup(() => refuse("no assertion"));
		const response = await get(server, "/console/api/notes", {
			method: "POST",
			headers: { origin: ORIGIN },
		});
		expect(response.status).toBe(403);
		expect(recorder.lines[0]?.fields.refusal).toBe("no assertion");
	});

	test("the page and assets are read only", async () => {
		const { server } = setup();
		expect(
			(
				await get(server, "/console/", {
					method: "POST",
					headers: { origin: ORIGIN },
				})
			).status,
		).toBe(405);
	});

	test("the event stream says changed once for a burst of changes", async () => {
		const { server, listeners } = setup();
		const response = await get(server, "/console/api/events");
		expect(response.headers.get("content-type")).toBe("text/event-stream");
		const reader = response.body?.getReader();
		if (!reader) throw new Error("no stream");
		const decoder = new TextDecoder();
		expect(decoder.decode((await reader.read()).value)).toBe("retry: 3000\n\n");
		for (const listener of listeners) {
			listener();
			listener();
			listener();
		}
		expect(decoder.decode((await reader.read()).value)).toBe(
			"event: changed\ndata: {}\n\n",
		);
		// A second burst after the first one is delivered is a second event, and only one.
		for (const listener of listeners) {
			listener();
			listener();
		}
		expect(decoder.decode((await reader.read()).value)).toBe(
			"event: changed\ndata: {}\n\n",
		);
		server.stop();
		expect((await reader.read()).done).toBe(true);
	});

	test("a change made before a stream opened is not sent to it", async () => {
		const { server, listeners } = setup();
		for (const listener of listeners) listener();
		const response = await get(server, "/console/api/events");
		const reader = response.body?.getReader();
		if (!reader) throw new Error("no stream");
		await reader.read(); // the retry line
		const pending = reader.read();
		const raced = await Promise.race([
			pending,
			new Promise((resolve) => setTimeout(() => resolve("quiet"), 400)),
		]);
		expect(raced).toBe("quiet");
		server.stop();
	});

	test("a client that stops reading is cut off after a backlog of events, and a reading one is not", async () => {
		const { server, listeners } = setup(() => admit(), 1);
		const slow = (await get(server, "/console/api/events")).body?.getReader();
		const keen = (await get(server, "/console/api/events")).body?.getReader();
		if (!slow || !keen) throw new Error("no stream");
		let keenEvents = 0;
		const draining = (async () => {
			for (;;) {
				const { done } = await keen.read();
				if (done) return;
				keenEvents++;
			}
		})();
		for (let i = 0; i < 40; i++) {
			for (const listener of listeners) listener();
			await new Promise((resolve) => setTimeout(resolve, 8));
		}
		// The slow client got its retry line and at most the backlog, and then its stream ended.
		let slowChunks = 0;
		for (;;) {
			const { done } = await slow.read();
			if (done) break;
			slowChunks++;
		}
		expect(slowChunks).toBeLessThanOrEqual(16);
		expect(keenEvents).toBeGreaterThan(20);
		server.stop();
		await draining;
	});

	test("refuses a thirty-third stream", async () => {
		const { server } = setup();
		for (let i = 0; i < 32; i++)
			expect((await get(server, "/console/api/events")).status).toBe(200);
		expect((await get(server, "/console/api/events")).status).toBe(503);
		server.stop();
	});
});

describe("a visitor who must sign in", () => {
	function signedOut(pathRouting: boolean) {
		const recorder = recordingLogger();
		return new ConsoleServer({
			mount: "/console",
			assets,
			authenticator: {
				authenticate: async () => ({
					refusal: "no session",
					status: 401,
					login: true,
				}),
			} as never,
			api: { handle: async () => Response.json({ ok: true }) },
			subscribe: () => undefined,
			logger: recorder.logger,
			surface: "app",
			...(pathRouting ? { pathRouting: true } : {}),
		});
	}
	const location = async (server: ConsoleServer, path: string) => {
		const response = await get(server, path);
		return [response.status, response.headers.get("location")];
	};

	test("a page navigation goes to the login page and carries a ?next the table allows", async () => {
		const server = signedOut(false);
		expect(await location(server, "/console/")).toEqual([
			303,
			"/console/login",
		]);
		expect(
			await location(server, "/console/?next=room:app:thread.abc"),
		).toEqual([
			303,
			`/console/login?next=${encodeURIComponent("room:app:thread.abc")}`,
		]);
		expect(await location(server, "/console/?next=p:crm-case")).toEqual([
			303,
			`/console/login?next=${encodeURIComponent("p:crm-case")}`,
		]);
	});

	test("a ?next that names another site, or a room of another surface, is dropped", async () => {
		const server = signedOut(false);
		for (const hostile of [
			"https://evil.example.test/",
			"//evil.example.test",
			"room:other:agent.x",
			"p:../x",
		])
			expect(
				await location(server, `/console/?next=${encodeURIComponent(hostile)}`),
			).toEqual([303, "/console/login"]);
	});

	test("with path routing the page's own path is the way back", async () => {
		const server = signedOut(true);
		expect(await location(server, "/console/profile")).toEqual([
			303,
			`/console/login?next=${encodeURIComponent("profile")}`,
		]);
	});

	test("an API call or a write is answered 401, not redirected", async () => {
		const server = signedOut(false);
		expect((await get(server, "/console/api/config")).status).toBe(401);
		expect((await get(server, "/console/", { method: "POST" })).status).toBe(
			401,
		);
	});

	test("hands a webhook's post to the webhooks before asking for a session, and the owner's webhook routes only to owners", async () => {
		const seen: string[] = [];
		const webhooks = {
			post: async (_request: Request, rest: string) => {
				seen.push(`post ${rest}`);
				return new Response(null, { status: 204 });
			},
			route: async (_request: Request, rest: string) => {
				seen.push(`route ${rest}`);
				return Response.json({ webhooks: [] });
			},
		};
		const refused = setup(() => refuse("no assertion"), undefined, undefined, {
			webhooks,
		});
		expect(
			(await get(refused.server, "/console/hooks/a/b", { method: "POST" }))
				.status,
		).toBe(204);
		const member: Visitor = { ...OWNER, tier: "member" };
		const members = setup(
			() => admit(),
			undefined,
			async () => ({ visitor: member }),
			{ webhooks },
		);
		expect(
			(await get(members.server, "/console/api/agents/infra/webhooks")).status,
		).toBe(403);
		const owners = setup(() => admit(), undefined, undefined, { webhooks });
		expect(
			(await get(owners.server, "/console/api/agents/infra/webhooks")).status,
		).toBe(200);
		expect(seen).toEqual(["post hooks/a/b", "route api/agents/infra/webhooks"]);
	});
});
