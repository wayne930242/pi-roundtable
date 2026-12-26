import type { HttpRoute, Logger } from "pi-roundtable";
import type { AssetBundle } from "../assets.ts";
import { json } from "../http.ts";
import { PAGE_HEADERS, SECURITY_HEADERS } from "../page-headers.ts";
import { servePwa } from "../pwa.ts";
import type { GuestMe, GuestSignedOut } from "./api-types.ts";
import type { GuestAsk, GuestDesk, GuestSeat } from "./desk.ts";
import { buffered, busy, GuestLimits, MAX_BODY } from "./limits.ts";
import type { SpaceGuestOptions } from "./options.ts";
import { guestPage, inApp } from "./page.ts";
import { sessionCookie, sessionHash } from "./sessions.ts";
import { GuestSignIn } from "./sign-in.ts";

const missing = () => new Response(null, { status: 404 });
const uuid =
	"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const space = new RegExp(
	`^/api/spaces/(${uuid})(?:/(data|records|frame/([0-9a-f]{64})))?$`,
);
const testPath = new RegExp(
	`^/api/spaces/frame-test/(${uuid})(?:/(${uuid})(/arrived)?)?$`,
);
const inside = new Set(["iframe", "frame", "object", "embed"]);

type Route =
	| GuestAsk
	| { kind: "arrived"; frame: string }
	| {
			kind: "page" | "login" | "callback" | "logout" | "me" | "icon" | "asset";
	  };
/** Match literal paths only. The edge must reject aliases already normalized by Bun. */
function allowed(method: string, path: string): Route | undefined {
	const get = method === "GET";
	if (get) {
		if (path === "/") return { kind: "page" };
		if (path === "/login") return { kind: "login" };
		if (path === "/auth/callback") return { kind: "callback" };
		if (path === "/icons/192.png" || path === "/icons/mark.svg")
			return { kind: "icon" };
		if (
			path === "/theme-init.js" ||
			/^\/assets\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(path)
		)
			return { kind: "asset" };
		if (path === "/api/me") return { kind: "me" };
		if (path === "/api/spaces") return { kind: "shelf" };
	} else if (method === "POST") {
		if (path === "/auth/logout") return { kind: "logout" };
		if (path === "/api/spaces/frame-test") return { kind: "start" };
	}
	const [, test, frame, arrived] = testPath.exec(path) ?? [];
	if (test) {
		if (get && frame)
			return arrived
				? { kind: "arrived", frame }
				: { kind: "trial", test, frame };
		if (method === "DELETE" && !frame) return { kind: "finish", test };
		return;
	}
	const [, id, area, hash] = space.exec(path) ?? [];
	if (!id) return;
	if (method === "POST" && area === "records") return { kind: "add", id };
	if (!get) return;
	if (hash) return { kind: "frame", id, hash };
	if (area === "data") return { kind: "data", id };
	if (!area) return { kind: "view", id };
}

function protect(response: Response) {
	const headers = response.headers;
	const csp = headers.get("content-security-policy");
	// Frame documents carry their own stricter, byte-for-byte policy.
	if (csp?.startsWith("sandbox ")) return response;
	for (const [name, value] of Object.entries(SECURITY_HEADERS))
		headers.set(name, value);
	headers.set(
		"content-security-policy",
		csp ?? PAGE_HEADERS["content-security-policy"],
	);
	headers.set("cross-origin-opener-policy", "same-origin");
	headers.set("cross-origin-resource-policy", "same-origin");
	headers.set("strict-transport-security", "max-age=31536000");
	headers.set("x-robots-tag", "noindex");
	headers.set(
		"cache-control",
		headers.get("cache-control") === "private, immutable"
			? "private, immutable"
			: "no-store",
	);
	return response;
}

interface Entry {
	options: SpaceGuestOptions;
	desk: GuestDesk;
	key: Buffer;
	logger: Pick<Logger, "warn">;
	assets: AssetBundle;
	presentation: Pick<GuestMe, "timeZone" | "locale" | "look">;
}

export function guestListener({
	options,
	desk,
	key,
	logger,
	assets,
	presentation,
}: Entry): HttpRoute {
	const { hostname, ownerName, listener } = options;
	const limits = new GuestLimits();
	const login = new GuestSignIn(options, key, desk, limits, logger);
	const pwa = { mount: "", title: ownerName, assets, look: presentation.look };
	const signedOut = (why: GuestSignedOut) => {
		const response = json(
			why.code === "ended"
				? { ...why, locale: presentation.locale, look: presentation.look }
				: why,
			401,
		);
		if (why.code !== "signed_out")
			response.headers.set("set-cookie", sessionCookie());
		return response;
	};
	// A Response can share a Blob's immutable bytes, even while several tabs are still reading it.
	const blobs = new Map<string, Blob>();
	function asset(path: string) {
		const file = assets.get(path === "/" ? "index.html" : path.slice(1));
		if (!file)
			return path === "/theme-init.js"
				? (servePwa("theme-init.js", pwa) ?? missing())
				: missing();
		let body = blobs.get(path);
		if (!body) {
			body = new Blob([file.body]);
			blobs.set(path, body);
		}
		return new Response(body, {
			headers: {
				"content-type": file.type,
				"cache-control": path.startsWith("/assets/")
					? "private, immutable"
					: "no-store",
			},
		});
	}
	async function seated(
		request: Request,
		route: Route,
		seat: GuestSeat,
	): Promise<Response> {
		const { id, name, address, expiresAt } = seat;
		switch (route.kind) {
			case "me":
				return json({
					id,
					name,
					address,
					ownerName,
					expiresAt,
					...presentation,
				} satisfies GuestMe);
			case "logout": {
				await desk.logout(seat);
				const response = json({ signedOut: true });
				response.headers.set("set-cookie", sessionCookie());
				return response;
			}
			case "shelf":
			case "view":
			case "data":
			case "add":
			case "frame":
			case "start":
			case "finish":
			case "trial":
				return desk.serve(seat, route, request);
			default:
				return missing();
		}
	}
	async function respond(request: Request) {
		const { headers, method } = request;
		const url = URL.parse(request.url);
		if (
			!url ||
			headers.has("upgrade") ||
			headers.get("host") !== hostname ||
			url.host !== hostname ||
			url.username ||
			url.password ||
			request.url.includes("#") ||
			request.url.split("?", 1)[0] !== url.origin + url.pathname ||
			(method !== "GET" && headers.get("origin") !== `https://${hostname}`)
		)
			return missing();
		const path = url.pathname;
		const route = allowed(method, path);
		if (!route) return missing();
		if (headers.get("x-forwarded-proto") === "http") {
			if (method !== "GET") return missing();
			return new Response(null, {
				status: 308,
				headers: { location: `https://${hostname}${path}${url.search}` },
			});
		}
		if (route.kind === "arrived") {
			desk.arrived(route.frame);
			return missing();
		}
		if (
			inside.has(headers.get("sec-fetch-dest") ?? "") &&
			route.kind !== "frame" &&
			route.kind !== "trial"
		)
			return missing();
		if (route.kind === "icon") return servePwa(path.slice(1), pwa) ?? missing();
		if (route.kind === "login") return login.login();
		if (route.kind === "callback") return login.callback(request);
		const hash = sessionHash(request);
		const absent = (why: GuestSignedOut) => {
			if (route.kind === "page")
				return guestPage(
					inApp(headers.get("user-agent") ?? "") ? "app" : "sign",
					ownerName,
					"",
					hostname,
				);
			if (route.kind === "asset") return missing();
			return signedOut(why);
		};
		if (!hash) return absent({ code: "signed_out" });
		const consume = route.kind !== "asset" && route.kind !== "page";
		const write = method !== "GET";
		const named = headers.get("x-space-guest");
		if (write && named === null) return signedOut({ code: "signed_out" });
		const seat = await limits.database.run(() =>
			desk.session(hash, consume, named),
		);
		if (seat instanceof Response) return seat;
		if ("code" in seat) {
			// An ended browser needs the page and its styles and script to ask /api/me once.
			if (!consume && seat.code === "ended") return asset(path);
			return absent(seat);
		}
		// Static files need a session, but never occupy this reader's two work slots.
		if (route.kind === "asset" || route.kind === "page") return asset(path);
		// Another tab may have changed the cookie since these words were typed. The
		// page can only narrow the session's rights, never choose a different seat.
		const read =
			route.kind === "shelf" || route.kind === "view" || route.kind === "data";
		if ((write || (read && named !== null)) && named !== seat.id)
			return signedOut({ code: "signed_out" });
		// Return admission to the caller: neither the guest queue nor a slow upload
		// may hold a request or database slot. Only two admissions per guest.
		return () =>
			limits.guest(seat.id, write, async (queued) => {
				const body =
					write && request.body
						? await limits.bodies.run(() => buffered(request))
						: request;
				if (body instanceof Response) return body;
				return limits.requests.run((waited) =>
					limits.database.run(async (dbWait) => {
						// A sign-out or revocation can overtake an upload or queued read.
						const current =
							write || queued || waited || dbWait
								? await desk.session(hash, consume, named)
								: seat;
						if ("code" in current) return absent(current);
						if (current.id !== seat.id || current.team !== seat.team)
							return missing();
						return seated(body, route, current);
					}),
				);
			});
	}
	return {
		name: "space-guests",
		listener,
		path: { prefix: "/" },
		maxRequestBodyBytes: MAX_BODY,
		async handle(request) {
			try {
				const answer = await limits.requests.run(() => respond(request));
				return protect(typeof answer === "function" ? await answer() : answer);
			} catch {
				logger.warn("guest entry: request failed");
				return protect(busy());
			}
		},
	};
}
