import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test";
import {
	APP_PROTOCOL,
	APP_PROTOCOL_VERSION,
	APPROVAL_PRINCIPAL,
	APPROVAL_PROTOCOL,
	type ApprovalServerFrame,
	type ApprovalSnapshot,
	type ClientFrame,
	type ConfigView,
	type ManagedApprovalView,
	type RoomView,
} from "../src/api-types.ts";
import { ZH_TW } from "../src/i18n/zh-tw.ts";
import { App } from "./app.tsx";
import { ExactApprovalCard } from "./components/cards-approval.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { api } from "./lib/api.ts";
import { store } from "./lib/app-store.ts";
import { waitingIndex } from "./lib/approval-index.ts";
import { useApproval } from "./lib/approvals.ts";
import { loadKit } from "./lib/kit.ts";
import { navigate } from "./lib/router.ts";
import { setConnection, useConnection } from "./lib/socket.ts";

class Socket {
	static readonly OPEN = 1;
	readyState = 1;
	sent: ClientFrame[] = [];
	onmessage?: (event: { data: string }) => void;
	onclose?: (event: { code: number }) => void;
	constructor(
		_url: URL,
		readonly offered: string[],
	) {
		socket = this;
	}
	send(raw: string) {
		this.sent.push(JSON.parse(raw));
	}
	close() {
		this.readyState = 3;
	}
	says(frame: ApprovalServerFrame) {
		this.onmessage?.({ data: JSON.stringify(frame) });
	}
}
const guide: RoomView = {
	key: "app:agent.guide",
	kind: "agent",
	name: "guide",
	displayName: "Guide",
	coordinator: true,
	home: false,
	readOnly: false,
	typing: false,
	stoppable: false,
	mode: { yolo: false, longRunning: false },
};
const { coordinator: _coordinator, ...agent } = guide;
const other: RoomView = {
	...agent,
	key: "app:agent.other",
	name: "other",
	home: true,
};
const child: RoomView = {
	...other,
	key: "app:thread.child",
	kind: "thread",
	parent: guide.key,
	readOnly: true,
};
const settings: ConfigView = {
	title: "Console",
	panes: ["rooms"],
	timeZone: "UTC",
	mountPath: "/app",
	app: {
		surface: "app",
		protocol: APP_PROTOCOL,
		approvals: APPROVAL_PROTOCOL,
		openCoordinator: true,
	},
};
const at = (n: number) => new Date(Date.UTC(2026, 2, 5, 10, n)).toISOString();
const viewer = "owner/a %";
function operation(room = other.key): ManagedApprovalView {
	return {
		kind: "managed",
		ref: crypto.randomUUID(),
		generation: crypto.randomUUID(),
		target: crypto.randomUUID(),
		at: at(2),
		expiresAt: new Date(Date.now() + 60000).toISOString(),
		phase: "open",
		presenter: "Source knight",
		requester: "Requester",
		message: "Publish one notice",
		origin: { kind: "web", room, seat: "other", turnId: crypto.randomUUID() },
	};
}
function native(room: string) {
	const op = operation(room),
		prompt = crypto.randomUUID();
	return {
		...op,
		prompt,
		frame: {
			kind: "approval",
			id: prompt,
			title: "Review",
			purpose: "action",
			message: op.message,
			at: op.at,
		} as const,
	};
}
let page: TestPage;
let socket: Socket;
let original: unknown;
let snapshot: ApprovalSnapshot;
let posted: { url: string; body: Record<string, unknown> }[];
let reply: (path: string, init: RequestInit) => Response | Promise<Response>;
let restore: () => void;
const all = (selector: string) => [
	...page.container.querySelectorAll<HTMLElement>(selector),
];
const changes = (...frames: ApprovalServerFrame[]) =>
	page.act(() => {
		for (const frame of frames) socket.says(frame);
	});
const ready = (principal = viewer): ApprovalServerFrame => ({
	type: "ready",
	protocol: APP_PROTOCOL_VERSION,
	approvals: true,
	principal,
	name: "Owner",
	uploads: { perMessage: 3, maxBytes: 800 },
});
function Twin({ id }: { id: string }) {
	const card = useApproval(id);
	return (
		<aside id="twin">
			{card ? <ExactApprovalCard card={card} timeZone="UTC" /> : null}
		</aside>
	);
}
async function boot(
	config = settings,
	frame: ApprovalServerFrame = ready(),
	twin?: string,
) {
	const spy = spyOn(api, "config").mockResolvedValue(config);
	try {
		await page.render(
			<>
				<App />
				{twin ? <Twin id={twin} /> : null}
			</>,
		);
		await page.act(() => Bun.sleep(30));
		await changes(frame);
		await page.act(() => Bun.sleep(40));
	} finally {
		spy.mockRestore();
	}
	expect(all("[data-primary] .messages")).toHaveLength(1);
}
beforeAll(async () => {
	page = await openPage();
	await Promise.all([
		loadKit(),
		import("./pages/room.tsx"),
		import("./components/host-ui.tsx"),
	]);
	original = Reflect.get(globalThis, "WebSocket");
	Reflect.set(globalThis, "WebSocket", Socket);
	Reflect.set(
		globalThis,
		"EventSource",
		class extends EventTarget {
			close() {}
		},
	);
});
afterAll(async () => {
	Reflect.set(globalThis, "WebSocket", original);
	await page.unmount();
	await releaseDom();
});
beforeEach(() => {
	window.history.replaceState(null, "", "/app/");
	snapshot = { cards: [], native: [] };
	posted = [];
	reply = (path) =>
		path === "api/approvals"
			? Response.json(snapshot)
			: new Response(null, { status: 404 });
	const list = spyOn(api, "rooms").mockResolvedValue({
		rooms: [other, guide, child],
		hidden: [],
		pins: [],
		folders: [],
	});
	const commands = spyOn(api, "roomCommands").mockResolvedValue({
		commands: [],
	});
	const history = spyOn(api, "messages").mockImplementation(async (room) => ({
		messages: [1, 3].map((id) => ({
			id,
			room,
			kind: "agent" as const,
			agent: "guide",
			author: "Guide",
			text: `Reply ${id}`,
			files: [],
			at: at(id),
		})),
		more: false,
		cards: [],
	}));
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
		url,
		init: RequestInit = {},
	) => {
		const path = String(url);
		if (!path.startsWith("api/approvals"))
			return new Response(null, { status: 404 });
		if (init.method === "POST")
			posted.push({ url: path, body: JSON.parse(String(init.body)) });
		return reply(path, init);
	}) as typeof fetch);
	restore = () => {
		list.mockRestore();
		commands.mockRestore();
		history.mockRestore();
		fetchSpy.mockRestore();
	};
});
afterEach(async () => {
	await page.render(null);
	useConnection().stop();
	setConnection(undefined);
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal: crypto.randomUUID(),
		name: "next",
		uploads: { perMessage: 0, maxBytes: 0 },
	});
	restore();
});

test("a foreign operation appears once in the mounted primary chat; a child slot joins by original prompt, and only one decision leaves", async () => {
	const a = operation(),
		b = native(child.key);
	snapshot = {
		cards: [a, b],
		native: [{ kind: "managed", prompt: b.prompt, canDecide: true }],
	};
	const pending = Promise.withResolvers<Response>();
	const pins: (string | null)[] = [];
	reply = (_path, init) => {
		pins.push(new Headers(init.headers).get(APPROVAL_PRINCIPAL));
		return init.method === "POST" ? pending.promise : Response.json(snapshot);
	};
	await boot();
	const projected = () => all(`[data-approval="${a.ref}"]`);
	expect(projected()).toHaveLength(1);
	expect(socket.offered).toEqual([APP_PROTOCOL, APPROVAL_PROTOCOL]);
	const draft = page.container.querySelector("textarea");
	if (!draft) throw new Error("no composer");
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(draft, "An unsent draft");
		draft.dispatchEvent(new Event("input", { bubbles: true }));
	});
	const scroll = all(".room-scroll")[0],
		reading = all('[data-mid="3"] .bubble')[0];
	if (!scroll || !reading) throw new Error("missing reading row");
	Object.defineProperties(scroll, {
		clientHeight: { value: 400 },
		scrollHeight: { value: 1800 },
	});
	scroll.scrollTop = 500;
	const y = () => 700 + (projected().length ? 80 : 0) - scroll.scrollTop;
	reading.getBoundingClientRect = () => new DOMRect(0, y(), 300, 50);
	const row = reading.closest("[data-mid]");
	if (!row) throw new Error("missing anchor");
	row.getBoundingClientRect = reading.getBoundingClientRect;
	await page.act(() => {
		scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
	});
	const start = y();
	snapshot.cards = [b];
	await changes({ type: "approvals_changed" });
	expect(scroll.scrollTop).toBe(420);
	expect(y()).toBe(start);
	snapshot.cards = [a, b];
	await changes({ type: "prompt", room: child.key, prompt: b.frame });
	expect(all(".messages .prompt")).toHaveLength(2);
	expect(all(`[data-approval="${b.ref}"]`)).toHaveLength(1);
	expect(projected()[0]?.textContent).toContain(a.requester);
	const press = projected()[0]?.querySelector<HTMLButtonElement>(
		"button:not(.secondary)",
	);
	if (!press) throw new Error("no approval");
	await page.act(() => {
		press.click();
		press.click();
	});
	expect(posted).toEqual([
		{
			url: `api/approvals/${a.ref}/decision`,
			body: {
				generation: a.generation,
				requestId: expect.any(String),
				choice: "approve",
			},
		},
	]);
	expect(pins.every((pin) => pin === encodeURIComponent(viewer))).toBe(true);
	expect(
		socket.sent.filter((f) => ["send", "approval", "stop"].includes(f.type)),
	).toEqual([]);
	expect(store.getState().rooms[guide.key]?.messages).toHaveLength(2);
	expect(store.getState().cardOrder).toEqual([b.prompt]);
	expect(window.location.pathname).toBe("/app/");
	expect(draft.value).toBe("An unsent draft");
	await page.act(() =>
		pending.resolve(
			Response.json({
				...a,
				phase: "queued",
				decision: { choice: "approve", at: at(4) },
			}),
		),
	);
	expect(projected()[0]?.textContent).toContain("Approved");
	expect(projected()[0]?.textContent).toContain("Approval is not a result");
});

const changed = { type: "approvals_changed" } as const;
const full = (id: string) => all(`.messages [data-approval="${id}"]`)[0];
const button = (root: HTMLElement | undefined, label: string) => {
	const found = [...(root?.querySelectorAll("button") ?? [])].find(
		(b) => b.textContent === label,
	);
	if (!found) throw new Error(`missing ${label}`);
	return found;
};

test("two surfaces share a claim; a lost reply reads the competing winner, no automatic resubmit or stale replay", async () => {
	const op = operation(),
		replacement = operation();
	snapshot.cards = [op];
	const lost = Promise.withResolvers<Response>();
	let checked = 0;
	reply = (path, init) => {
		if (init.method === "POST") return lost.promise;
		if (path === `api/approvals/${op.ref}`) {
			checked++;
			return Response.json({
				...op,
				phase: "declined",
				decision: { choice: "decline", at: at(5) },
			});
		}
		return Response.json(snapshot);
	};
	await boot(settings, ready(), op.ref);
	const first = button(full(op.ref), "Approve once"),
		second = button(all("#twin")[0], "Decline");
	await page.act(() => {
		first.click();
		second.click();
	});
	expect(posted).toHaveLength(1);
	expect(second.disabled).toBe(true);
	await page.act(() => lost.reject(new Error("lost reply")));
	expect(checked).toBeGreaterThan(0);
	expect(full(op.ref)?.textContent).toContain("Declined");
	expect(all("#twin button")).toHaveLength(0);
	snapshot.cards = [op, replacement];
	await changes(changed);
	expect(waitingIndex(store.getState()).map((row) => row.id)).toEqual([
		replacement.ref,
	]);
	expect(all("#twin [data-approval]")[0]?.dataset.approval).toBe(op.ref);
	await page.act(() => {
		first.click();
		second.click();
	});
	expect(posted).toHaveLength(1);
});

test("an exact Stop outlives approval; an identical reissue needs its own answer and target", async () => {
	const op = operation(),
		next = operation();
	snapshot.cards = [op];
	let stopped = false;
	const queued = {
		...op,
		phase: "queued",
		decision: { choice: "approve", at: at(3) },
	};
	reply = (path) => {
		if (path === `api/approvals/${op.ref}/decision`)
			return Response.json(queued);
		if (path === `api/approvals/${op.ref}/stop`) {
			stopped = true;
			snapshot.cards = [next];
			return Response.json({
				ref: op.ref,
				generation: op.generation,
				phase: "stopped",
				stoppedAt: at(4),
			});
		}
		if (path === `api/approvals/${op.ref}`)
			return Response.json(
				stopped ? { ...queued, phase: "stopped", stoppedAt: at(4) } : queued,
			);
		if (path === `api/approvals/${next.ref}/decision`)
			return Response.json({
				...next,
				phase: "declined",
				decision: { choice: "decline", at: at(6) },
			});
		return Response.json(snapshot);
	};
	await boot();
	const stale = store.getState().approvals?.byRef.get(op.ref);
	if (!stale) throw new Error("missing operation");
	await page.click(button(full(op.ref), "Approve once"));
	expect(full(op.ref)?.querySelectorAll("button")).toHaveLength(1);
	await page.click(button(full(op.ref), "Stop operation"));
	expect(full(op.ref)?.textContent).toContain("Approved");
	expect(full(op.ref)?.textContent).toContain("Stopped");
	expect(full(op.ref)?.querySelectorAll("button")).toHaveLength(0);
	await store.approvals.stop(stale);
	await store.approvals.decide(stale, "approve");
	expect(posted).toHaveLength(2);
	expect(posted[1]).toEqual({
		url: `api/approvals/${op.ref}/stop`,
		body: {
			generation: op.generation,
			target: op.target,
			requestId: expect.any(String),
		},
	});
	await page.click(button(full(next.ref), "Decline"));
	expect(posted[2]).toMatchObject({
		url: `api/approvals/${next.ref}/decision`,
		body: { generation: next.generation, choice: "decline" },
	});
	expect(new Set(posted.map((entry) => entry.body.requestId)).size).toBe(3);
	expect(
		socket.sent.filter((f) =>
			["approval_stop", "stop", "send"].includes(f.type),
		),
	).toEqual([]);
});

test("a private scheduled card is never restored by an old fetch or click across logins, disconnection or gate loss", async () => {
	const op = operation();
	op.origin = { kind: "personal", turnId: "run", scheduled: true };
	snapshot.cards = [op];
	await boot();
	expect(full(op.ref)?.textContent).toContain("Personal schedule");
	const originalCard = store.getState().approvals?.byRef.get(op.ref);
	if (!originalCard) throw new Error("missing operation");
	const late = Promise.withResolvers<Response>();
	let held = false;
	reply = (_path, init) => {
		if (
			new Headers(init.headers).get(APPROVAL_PRINCIPAL) ===
			encodeURIComponent(viewer)
		) {
			held = true;
			return late.promise;
		}
		return Response.json({ cards: [], native: [] });
	};
	await changes(changed);
	expect(held).toBe(true);
	await changes(ready("other"));
	await page.act(() => late.resolve(Response.json(snapshot)));
	expect(full(op.ref)).toBeUndefined();
	await store.approvals.decide(originalCard, "approve");
	expect(posted).toEqual([]);
	reply = () => Response.json(snapshot);
	await changes(ready());
	expect(full(op.ref)).toBeDefined();
	await page.act(() => socket.onclose?.({ code: 1006 }));
	expect(full(op.ref)).toBeUndefined();
	expect(waitingIndex(store.getState())).toHaveLength(0);
	await page.act(() => {
		window.dispatchEvent(new Event("online"));
	});
	await changes(ready());
	expect(full(op.ref)).toBeDefined();
	await changes({
		type: "gate",
		steps: [
			{ id: "step", label: "Step", required: true, open: { page: "profile" } },
		],
	});
	expect(store.getState().approvals?.byRef.size).toBe(0);
	expect(page.container.textContent).not.toContain(op.message);
});

test("one protocol, newest snapshot wins on focus and source changes; a room with the same title never becomes primary", async () => {
	const op = operation();
	snapshot.cards = [op];
	await boot();
	const old = Promise.withResolvers<Response>();
	let requested = 0;
	reply = () =>
		++requested === 1 ? old.promise : Response.json({ cards: [], native: [] });
	await page.act(() => {
		window.dispatchEvent(new Event("focus"));
	});
	expect(requested).toBe(1);
	await changes({ type: "room_changed", room: other.key });
	await page.act(() => old.resolve(Response.json(snapshot)));
	expect(full(op.ref)).toBeUndefined();
	reply = () => Response.json(snapshot);
	await changes({ type: "task_status_changed" });
	expect(full(op.ref)).toBeDefined();
	await page.act(() => navigate("room", other.key));
	await page.act(() => Bun.sleep(40));
	expect(full(op.ref)).toBeUndefined();
	expect(waitingIndex(store.getState(), { room: other.key })).toHaveLength(1);
	await page.act(() => navigate(""));
	await page.act(() => Bun.sleep(40));
	expect(full(op.ref)).toBeDefined();
});

test("shared room: a readable native prompt with named or empty approvers is never its own authority for either choice", async () => {
	const op = native(guide.key);
	const denied = {
		...op.frame,
		approvers: ["Owner"],
		speakerOnly: true as const,
	};
	const ordinary = { ...op.frame, id: crypto.randomUUID(), approvers: [] };
	snapshot.native = [
		{ prompt: op.prompt, kind: "managed", canDecide: false },
		{ prompt: ordinary.id, kind: "ordinary", canDecide: false },
	];
	await boot();
	await changes(
		{ type: "prompt", room: guide.key, prompt: denied },
		{ type: "prompt", room: guide.key, prompt: ordinary },
	);
	expect(all(".messages .prompt")).toHaveLength(2);
	const controls = all(".messages .prompt button");
	expect(controls).toHaveLength(4);
	expect(controls.every((b) => b.hasAttribute("disabled"))).toBe(true);
	expect(waitingIndex(store.getState())).toEqual([]);
	snapshot.native = [
		{ prompt: op.prompt, kind: "managed", canDecide: false },
		{ prompt: ordinary.id, kind: "ordinary", canDecide: true },
	];
	await changes(changed);
	expect(waitingIndex(store.getState()).map((row) => row.id)).toEqual([
		ordinary.id,
	]);
	const actual = all(`[data-card="${ordinary.id}"]`)[0];
	expect(actual?.querySelectorAll("button:disabled")).toHaveLength(0);
	await page.click(button(actual, "Decline"));
	expect(socket.sent.filter((f) => f.type === "approval")).toEqual([
		{ type: "approval", prompt: ordinary.id, approved: false },
	]);
	expect(posted).toEqual([]);
});

test("a proven live fixture preserves original wording and revision; closing its native slot retires stale replay", async () => {
	const op = native(guide.key);
	const wording = {
		approve: "Keep going",
		decline: "End turn",
		approved: "Kept going",
		declined: "Turn ended",
		footer: "Only this turn",
	};
	const frame = { ...op.frame, wording, purpose: "turn-timeout" as const };
	const live = {
		kind: "live" as const,
		ref: op.prompt,
		generation: op.generation,
		revision: 1 as const,
		room: guide.key,
		source: "Source",
		requester: "Request",
		at: op.at,
		expiresAt: op.expiresAt,
		frame,
	};
	const won = {
		kind: "live",
		ref: live.ref,
		generation: live.generation,
		revision: 2,
		outcome: "approved",
		closedAt: at(5),
		by: "Reader",
	};
	snapshot = {
		cards: [live],
		native: [{ prompt: op.prompt, kind: "live", canDecide: true }],
	};
	reply = (path) => Response.json(path === "api/approvals" ? snapshot : won);
	await boot();
	await changes({ type: "prompt", room: guide.key, prompt: frame });
	expect(all(".messages .prompt")).toHaveLength(1);
	expect(full(live.ref)?.textContent).toContain(wording.footer);
	await page.click(button(full(live.ref), wording.approve));
	expect(posted[0]?.body).toEqual({
		generation: live.generation,
		revision: 1,
		requestId: expect.any(String),
		choice: "approve",
	});
	await changes(
		{ type: "prompt_closed", prompt: op.prompt, outcome: "approved" },
		{ type: "prompt", room: guide.key, prompt: frame },
		changed,
	);
	expect(waitingIndex(store.getState())).toHaveLength(0);
	expect(full(live.ref)?.textContent).toContain("Reader");
	expect(full(live.ref)?.textContent).toContain(wording.approved);
	expect(full(live.ref)?.querySelectorAll("button")).toHaveLength(0);
});

test("the unnegotiated client uses legacy approvals without extra fetches", async () => {
	let reads = 0;
	reply = () => {
		reads++;
		return Response.json(snapshot);
	};
	await boot({
		...settings,
		app: {
			surface: "app",
			protocol: APP_PROTOCOL,
			approvals: "unsupported",
			openCoordinator: true,
		},
	});
	const op = native(guide.key);
	await changes({ type: "prompt", room: guide.key, prompt: op.frame }, changed);
	expect(socket.offered).toEqual([APP_PROTOCOL]);
	expect(reads).toBe(0);
	await page.click(button(all(".messages .prompt")[0], "Approve"));
	expect(socket.sent.at(-1)).toEqual({
		type: "approval",
		prompt: op.prompt,
		approved: true,
	});
});

test("the built-in catalog, server dates and order of equal-time operations survive an expired replay", async () => {
	const a = operation(),
		b = operation(),
		old = operation();
	old.expiresAt = new Date(0).toISOString();
	snapshot.cards = [old, b, a];
	await boot({ ...settings, locale: "zh-TW", timeZone: "Asia/Taipei" });
	expect(
		all(".messages > [data-mid],.messages [data-approval]").map(
			(el) => el.dataset.mid ?? el.dataset.approval,
		),
	).toEqual(["1", ...[b.ref, a.ref].sort(), "3"]);
	expect(full(a.ref)?.textContent).toContain(
		ZH_TW["Approve once"] ?? "missing",
	);
	expect(full(a.ref)?.textContent).toContain(ZH_TW.Decline ?? "missing");
	expect(full(a.ref)?.querySelector("time")?.dateTime).toBe(a.expiresAt);
	expect(full(a.ref)?.querySelector("time")?.textContent).toContain(
		ZH_TW["(Taipei)"] ?? "missing",
	);
	expect(waitingIndex(store.getState())).toHaveLength(2);
});
