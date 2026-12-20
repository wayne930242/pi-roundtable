import { expect, test } from "bun:test";

type Listener = (event: unknown) => void;

interface Shown {
	title: string;
	options: Record<string, unknown>;
}

/** Loads the worker over a stand-in for its global scope and returns what it did. */
async function worker(
	windows: {
		url: string;
		controlled?: boolean;
		frameType?: string;
		probe?: (port: MessagePort | undefined) => void;
	}[] = [],
	held: { tag: string }[] = [],
) {
	const listeners = new Map<string, Listener>();
	const shown: Shown[] = [];
	const closed: string[] = [];
	const badges: (number | "clear")[] = [];
	const receipts: { url: string; body: unknown; credentials?: string }[] = [];
	const opened: string[] = [];
	const focused: string[] = [];
	const told: unknown[] = [];
	const scope = {
		registration: {
			scope: "https://app.example.test/console/",
			showNotification: async (
				title: string,
				options: Record<string, unknown>,
			) => void shown.push({ title, options }),
			getNotifications: async (options?: { tag?: string }) =>
				held
					.filter((one) => !options?.tag || one.tag === options.tag)
					.map((one) => ({
						data: undefined,
						close: () => void closed.push(one.tag),
					})),
		},
		navigator: {
			setAppBadge: async (count: number) => void badges.push(count),
			clearAppBadge: async () => void badges.push("clear"),
		},
		clients: {
			claim: async () => undefined,
			matchAll: async ({
				includeUncontrolled,
			}: {
				includeUncontrolled: boolean;
			}) =>
				windows
					.filter(
						(window) => includeUncontrolled || window.controlled !== false,
					)
					.map((window, index) => ({
						id: String(index),
						url: window.url,
						frameType: window.frameType ?? "top-level",
						focus: async () => void focused.push(window.url),
						postMessage: (message: unknown, ports?: MessagePort[]) => {
							told.push(message);
							window.probe?.(ports?.[0]);
						},
					})),
			openWindow: async (url: string) => void opened.push(url),
		},
		skipWaiting: async () => undefined,
		addEventListener: (type: string, listener: Listener) =>
			void listeners.set(type, listener),
	};
	// The worker reads its globals once, as it loads; they are put back so no other test sees them.
	const globals = globalThis as Record<string, unknown>;
	const before = ["self", "__PRECACHE__", "__VERSION__"].map(
		(name) => [name, name in globals, globals[name]] as const,
	);
	globals.self = scope;
	globals.__PRECACHE__ = [];
	globals.__VERSION__ = "test";
	try {
		await import(`./sw.ts?${Math.random()}`);
	} finally {
		for (const [name, had, value] of before)
			if (had) globals[name] = value;
			else delete globals[name];
	}
	const fire = async (type: string, event: object) => {
		const pending: Promise<unknown>[] = [];
		// The worker posts its receipts with the global `fetch`.
		const before = globals.fetch;
		globals.fetch = async (input: URL | string, init?: RequestInit) => {
			receipts.push({
				url: String(input),
				body: JSON.parse(String(init?.body)),
				...(init?.credentials ? { credentials: init.credentials } : {}),
			});
			return new Response("{}");
		};
		try {
			listeners.get(type)?.({
				...event,
				waitUntil: (work: Promise<unknown>) => void pending.push(work),
			});
			await Promise.all(pending);
		} finally {
			globals.fetch = before;
		}
	};
	return {
		fire,
		shown,
		opened,
		focused,
		told,
		listeners,
		closed,
		badges,
		receipts,
	};
}

const push = (payload: unknown) => ({
	data: { json: () => payload },
});

test("a push shows its title, text and tag, and remembers where a tap goes", async () => {
	const sw = await worker();
	await sw.fire(
		"push",
		push({
			title: "Card waiting",
			body: "Send it?",
			tag: "app:agent.guide",
			url: "/console/#/room/app%3Aagent.guide",
		}),
	);
	expect(sw.shown).toHaveLength(1);
	expect(sw.shown[0]?.title).toBe("Card waiting");
	expect(sw.shown[0]?.options).toMatchObject({
		body: "Send it?",
		tag: "app:agent.guide",
		data: { url: "https://app.example.test/console/#/room/app%3Aagent.guide" },
	});
});

test("a push that cannot be read still shows a notification, and a link outside the app goes to the app", async () => {
	const sw = await worker();
	await sw.fire("push", {
		data: {
			json: () => {
				throw new Error("not json");
			},
		},
	});
	await sw.fire("push", { data: null });
	await sw.fire("push", push({ title: 7, url: "https://evil.example/phish" }));
	expect(sw.shown.map((one) => one.title)).toEqual([
		"Roundtable",
		"Roundtable",
		"Roundtable",
	]);
	expect(sw.shown[2]?.options.data).toEqual({
		url: "https://app.example.test/console/",
	});
});

test("a tap opens the room in the open window, or in a new one", async () => {
	const url = "https://app.example.test/console/#/room/x";
	const open = await worker([{ url: "https://app.example.test/console/" }]);
	const closed: string[] = [];
	await open.fire("notificationclick", {
		notification: { close: () => void closed.push("closed"), data: { url } },
	});
	expect(closed).toEqual(["closed"]);
	expect(open.focused).toEqual(["https://app.example.test/console/"]);
	expect(open.told).toEqual([{ type: "roundtable:open", url }]);
	expect(open.opened).toEqual([]);
	const none = await worker([]);
	await none.fire("notificationclick", {
		notification: { close: () => undefined, data: { url } },
	});
	expect(none.opened).toEqual([url]);
});

/** Runs one GET through the worker's fetch handler over stand-ins for the cache and the network. */
async function fetched(path: string) {
	const stored = new Map<string, Response>();
	const globals = globalThis as Record<string, unknown>;
	const before = ["caches", "fetch"].map(
		(name) => [name, name in globals, globals[name]] as const,
	);
	const cache = {
		match: async (request: Request) => stored.get(request.url),
		put: async (request: Request, response: Response) =>
			void stored.set(request.url, response),
	};
	globals.caches = { open: async () => cache };
	globals.fetch = async () => new Response("body");
	try {
		const sw = await worker();
		let answered: Promise<Response> | undefined;
		sw.listeners.get("fetch")?.({
			request: new Request(`https://app.example.test/console/${path}`),
			respondWith: (response: Promise<Response>) => {
				answered = response;
			},
		});
		await answered;
		return { answered: answered !== undefined, stored };
	} finally {
		for (const [name, had, value] of before)
			if (had) globals[name] = value;
			else delete globals[name];
	}
}

test("the round table's WebGL chunk is cached when it is first fetched, while the API still bypasses the worker", async () => {
	const chunk = await fetched("chunk-table3d-m7wew621.js");
	expect(chunk.answered).toBe(true);
	expect([...chunk.stored.keys()]).toEqual([
		"https://app.example.test/console/chunk-table3d-m7wew621.js",
	]);
	const api = await fetched("api/rooms");
	expect(api.answered).toBe(false);
	expect(api.stored.size).toBe(0);
	const other = await fetched("chunk-other-m7wew621.js");
	expect(other.answered).toBe(false);
});

test("the files pane's editor and language chunks are cached when they are first fetched, and a workspace file never is", async () => {
	for (const name of [
		"chunk-codeeditor-a1b2c3d4.js",
		"chunk-lang-python-a1b2c3d4.js",
	]) {
		const chunk = await fetched(name);
		expect(chunk.answered).toBe(true);
		expect([...chunk.stored.keys()]).toEqual([
			`https://app.example.test/console/${name}`,
		]);
	}
	for (const path of [
		"api/workspace",
		"api/workspace/agents/file?path=a.ts",
		"api/workspace/agents/raw?path=a.png",
		"api/workspace/agents/list?path=",
	]) {
		const file = await fetched(path);
		expect(file.answered).toBe(false);
		expect(file.stored.size).toBe(0);
	}
});

const ROOM =
	"https://app.example.test/console/#/room/app%3Ainbox.abcdefgh?message=42";
const RECEIPTS = "https://app.example.test/console/api/push/receipts";

test("a notice push is shown until it is dealt with when urgent, replaces its own tag, sets the count and reports that it arrived", async () => {
	const sw = await worker();
	await sw.fire(
		"push",
		push({
			kind: "notice",
			title: "Customer is waiting",
			tag: "thread:abc",
			url: "/console/#/room/app%3Ainbox.abcdefgh?message=42",
			badge: 3,
			urgency: "high",
		}),
	);
	expect(sw.shown).toHaveLength(1);
	expect(sw.shown[0]?.options).toMatchObject({
		tag: "thread:abc",
		renotify: true,
		requireInteraction: true,
		data: { url: ROOM, tag: "thread:abc", kind: "notice" },
	});
	expect(sw.badges).toEqual([3]);
	expect(sw.receipts).toEqual([
		{
			url: RECEIPTS,
			body: { tag: "thread:abc", event: "received" },
			credentials: "include",
		},
	]);
	// A normal one does not insist, and a count of zero clears the icon.
	await sw.fire(
		"push",
		push({ kind: "test", title: "T", tag: "test:1", badge: 0 }),
	);
	expect(sw.shown[1]?.options.requireInteraction).toBeUndefined();
	expect(sw.badges).toEqual([3, "clear"]);
	expect(sw.receipts[1]?.body).toEqual({ tag: "test:1", event: "received" });
});

test("the agent rooms' own pushes post no receipt and leave the count alone", async () => {
	const sw = await worker();
	await sw.fire(
		"push",
		push({ kind: "card", title: "Card waiting", tag: "app:agent.guide" }),
	);
	await sw.fire(
		"push",
		push({ kind: "reply", title: "Guide", tag: "app:agent.guide" }),
	);
	await sw.fire("push", push({ title: "Old", tag: "x" }));
	expect(sw.shown).toHaveLength(3);
	expect(sw.receipts).toEqual([]);
	expect(sw.badges).toEqual([]);
	// A badge that is not a count is ignored.
	await sw.fire(
		"push",
		push({ kind: "notice", title: "N", tag: "n", badge: -1 }),
	);
	await sw.fire(
		"push",
		push({ kind: "notice", title: "N", tag: "n", badge: "3" }),
	);
	expect(sw.badges).toEqual([]);
});

test("a clear push closes the notification under its tag, sets the count and shows nothing", async () => {
	const sw = await worker([], [{ tag: "thread:abc" }, { tag: "other" }]);
	await sw.fire("push", push({ kind: "clear", tag: "thread:abc", badge: 1 }));
	expect(sw.shown).toEqual([]);
	expect(sw.closed).toEqual(["thread:abc"]);
	expect(sw.badges).toEqual([1]);
	expect(sw.receipts).toEqual([]);
});

test("a tap with the app open brings that window forward and sends it to exactly the room, message and all", async () => {
	const open = await worker([
		{ url: "https://app.example.test/console/#/rooms" },
	]);
	await open.fire("notificationclick", {
		notification: {
			close: () => undefined,
			data: { url: ROOM, tag: "thread:abc", kind: "notice" },
		},
	});
	expect(open.focused).toEqual(["https://app.example.test/console/#/rooms"]);
	expect(open.told).toEqual([{ type: "roundtable:open", url: ROOM }]);
	expect(open.opened).toEqual([]);
	expect(open.receipts).toEqual([
		{
			url: RECEIPTS,
			body: { tag: "thread:abc", event: "opened" },
			credentials: "include",
		},
	]);
});

test("a tap from a cold start opens a window at exactly the room's address", async () => {
	const cold = await worker([]);
	await cold.fire("notificationclick", {
		notification: {
			close: () => undefined,
			data: { url: ROOM, tag: "thread:abc", kind: "notice" },
		},
	});
	expect(cold.opened).toEqual([ROOM]);
	expect(cold.focused).toEqual([]);
	expect(cold.receipts[0]?.body).toEqual({
		tag: "thread:abc",
		event: "opened",
	});
	// A page of the host opens the same way, with its query.
	const page = "https://app.example.test/console/p/mailboxes?box=1";
	const other = await worker([]);
	await other.fire("notificationclick", {
		notification: {
			close: () => undefined,
			data: { url: page, kind: "notice", tag: "t" },
		},
	});
	expect(other.opened).toEqual([page]);
});

test("a tap on a card or reply push opens its room and posts no receipt", async () => {
	const url = "https://app.example.test/console/#/room/app%3Aagent.guide";
	const sw = await worker([]);
	await sw.fire("notificationclick", {
		notification: {
			close: () => undefined,
			data: { url, kind: "card", tag: "app:agent.guide" },
		},
	});
	expect(sw.opened).toEqual([url]);
	expect(sw.receipts).toEqual([]);
});

const ref = "adeabdde-b44c-4ca2-a797-3135a2d63684";
const base = "https://app.example.test/console/";
const exact = {
	kind: "card",
	title: "Card waiting",
	tag: "app:agent.a",
	room: "app:agent.a",
	url: "/console/room/app%3Aagent.a",
	approval: ref,
};
async function tap(sw: Awaited<ReturnType<typeof worker>>, payload: object) {
	await sw.fire("push", push(payload));
	await sw.fire("notificationclick", {
		notification: { close() {}, data: sw.shown[0]?.options.data },
	});
	expect(sw.receipts).toEqual([]);
}

test("an exact card or cap brings only the app forward, ahead of room routing, without a receipt", async () => {
	for (const kind of ["card", "cap"]) {
		const open = await worker([
			{ url: `${base}login` },
			{ url: `${base}#/rooms` },
		]);
		await tap(open, { ...exact, kind });
		expect(open.focused).toEqual([`${base}#/rooms`]);
		expect(open.told).toEqual([{ type: "roundtable:approval", approval: ref }]);
		expect(open.opened).toEqual([]);
	}
});

test("a hard-reloaded app accepts the exact tap on its own port, not via the first window", async () => {
	const received: unknown[] = [];
	const probes: string[] = [];
	const hardReload = `${base}room/same`;
	const sw = await worker([
		...[
			`${base}login`,
			`${base}files/private`,
			`${base}?rt-open`,
			`${base}api/session`,
			`${base}auth/logout`,
			`${base}avatars/a`,
			`${base}../other/`,
			"https://other.test/console/",
		].map((url) => ({ url, controlled: false, probe: () => probes.push(url) })),
		{
			url: base,
			controlled: false,
			frameType: "nested",
			probe: () => probes.push("nested"),
		},
		{
			url: `${base}old`,
			controlled: false,
			probe: (port) => {
				probes.push("old");
				port?.postMessage({ type: "unknown" });
			},
		},
		{
			url: hardReload,
			controlled: false,
			probe: (port) => {
				probes.push("app");
				if (!port) return;
				port.onmessage = (event) => {
					received.push(event.data);
					port.close();
				};
				port.postMessage({ type: "roundtable:ready" });
			},
		},
	]);
	await tap(sw, exact);
	expect(sw.opened).toEqual([]);
	expect(sw.focused).toEqual([hardReload]);
	expect(probes).toEqual(["old", "app"]);
	expect(sw.told).toEqual([
		{ type: "roundtable:probe" },
		{ type: "roundtable:probe" },
	]);
	await Bun.sleep(10);
	expect(received).toEqual([{ type: "roundtable:approval", approval: ref }]);
});

test("a controlled app wins; a URL match alone gets no locator when no app answers", async () => {
	const stale = { url: `${base}room/old`, controlled: false };
	const preferred = await worker([stale, { url: base }]);
	await tap(preferred, exact);
	expect(preferred.focused).toEqual([base]);
	expect(preferred.told).toEqual([
		{ type: "roundtable:approval", approval: ref },
	]);
	const cold = await worker([stale]);
	await tap(cold, exact);
	expect(cold.focused).toEqual([]);
	expect(cold.told).toEqual([{ type: "roundtable:probe" }]);
	expect(cold.opened).toEqual([`${base}?rt-open#${ref}`]);
});

test("a late reply to an older probe cannot re-open it over the newer tap", async () => {
	const ports: MessagePort[] = [];
	const received: unknown[] = [];
	const sw = await worker([
		{
			url: base,
			controlled: false,
			probe: (port) => {
				if (!port) return;
				ports.push(port);
				port.onmessage = (event) => received.push(event.data);
			},
		},
	]);
	const click = (approval: string) => {
		const pending: Promise<void>[] = [];
		sw.listeners.get("notificationclick")?.({
			notification: { close() {}, data: { ...exact, approval } },
			waitUntil: (task: Promise<void>) => pending.push(task),
		});
		return Promise.all(pending);
	};
	const second = crypto.randomUUID();
	const old = click(ref);
	await Bun.sleep(10);
	const current = click(second);
	await Bun.sleep(10);
	ports[1]?.postMessage({ type: "roundtable:ready" });
	ports[0]?.postMessage({ type: "roundtable:ready" });
	await Promise.all([old, current]);
	await Bun.sleep(10);
	for (const port of ports) port.close();
	expect(sw.opened).toEqual([]);
	expect(sw.focused).toEqual([base]);
	expect(received).toEqual([{ type: "roundtable:approval", approval: second }]);
});

test("cold approval opens under the worker mount with only a fragment locator, never the room or message", async () => {
	const cold = await worker([{ url: "https://app.example.test/console-2/" }]);
	await tap(cold, { ...exact, url: "/console/#/room/app%3Aagent.a" });
	expect(cold.opened).toEqual([`${base}?rt-open#${ref}`]);
	expect(cold.told).toEqual([]);
});

test("the one-off cold launch bridges the login redirect in this tab without caching or embedding the ref", async () => {
	const sw = await worker();
	await tap(sw, exact);
	const target = new URL(sw.opened[0] ?? "");
	target.hash = "";
	let response: Response | undefined;
	sw.listeners.get("fetch")?.({
		request: { url: target.href, method: "GET", mode: "navigate" },
		respondWith(value: Response) {
			response = value;
		},
	});
	expect(response?.headers.get("cache-control")).toBe("no-store");
	const html = await response?.text();
	expect(html).not.toContain(ref);
	expect(html).toContain(
		"sessionStorage.setItem('rt-open:' + location.pathname",
	);
	expect(html).toContain("location.replace('./')");
	const nonce = html?.match(/nonce="([a-f0-9-]+)"/)?.[1];
	expect(nonce).toBeDefined();
	expect(response?.headers.get("content-security-policy")).toContain(
		`script-src 'nonce-${nonce}'`,
	);
});

test("malformed or out-of-scope approval links never degrade to another locator or room jump", async () => {
	for (const invalid of [
		{ approval: "" },
		{ approval: [ref] },
		{ approval: `${ref}?x` },
		{ url: "/outside/" },
		{ url: "https://other.example.test/console/" },
	]) {
		const open = await worker([{ url: base }]);
		await tap(open, { ...exact, ...invalid });
		expect(open.told).toEqual([
			{ type: "roundtable:approval", approval: null },
		]);
	}
});

test("a tap whose address is outside the app opens the app, never the address", async () => {
	const sw = await worker([]);
	await sw.fire("notificationclick", {
		notification: {
			close: () => undefined,
			data: { url: "https://evil.example/", kind: "notice", tag: "t" },
		},
	});
	expect(sw.opened).toEqual(["https://app.example.test/console/"]);
});
