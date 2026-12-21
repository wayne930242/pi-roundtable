import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL,
	APP_PROTOCOL_VERSION,
	APPROVAL_PROTOCOL,
	type ApprovalSnapshot,
	type ClientFrame,
	type ManagedApprovalView,
} from "../src/api-types.ts";
import { ExactApprovalCard } from "./components/cards-approval.tsx";
import { RoomLog } from "./components/room-log.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store, useSelector } from "./lib/app-store.ts";
import { useApproval, useWaiting } from "./lib/approvals.ts";
import { ConfigContext } from "./lib/config.ts";
import { loadKit } from "./lib/kit.ts";
import type { Action } from "./lib/rooms.ts";
import { AppConnection, setConnection } from "./lib/socket.ts";

let page: TestPage;
let restore: () => void;
let serve: () => Response | Promise<Response>;
let writes: ClientFrame[];
const room = "source";
const prompt = {
	id: crypto.randomUUID(),
	kind: "approval",
	title: "Original",
	message: "Send a note",
	purpose: "action",
	at: new Date().toISOString(),
	approval: { action: "send", tool: "note", input: {} },
} as const;
const other = { ...prompt, id: crypto.randomUUID() };
const op: ManagedApprovalView = {
	kind: "managed",
	ref: crypto.randomUUID(),
	generation: crypto.randomUUID(),
	at: prompt.at,
	expiresAt: new Date(Date.now() + 600000).toISOString(),
	phase: "open",
	origin: { kind: "web", room, seat: "guide", turnId: crypto.randomUUID() },
	presenter: "Guide",
	requester: "Owner",
	message: prompt.message,
	frame: other,
	prompt: other.id,
};
const list: ApprovalSnapshot = {
	cards: [op],
	native: [
		{ prompt: prompt.id, kind: "ordinary", canDecide: true },
		{ prompt: other.id, kind: "managed", canDecide: true },
	],
};
const ordinary: ApprovalSnapshot = {
	cards: [],
	native: [{ prompt: prompt.id, kind: "ordinary", canDecide: true }],
};
const ready = {
	type: "ready",
	principal: "owner",
	name: "Owner",
	protocol: APP_PROTOCOL_VERSION,
	approvals: true,
	uploads: { perMessage: 1, maxBytes: 1 },
} as const;
const actions = (...frames: Action[]) =>
	page.act(() => {
		for (const frame of frames) store.dispatch(frame);
	});
const local = () =>
	page.container.querySelector<HTMLElement>(
		`[data-card="${prompt.id}"] .prompt`,
	);
const exact = () =>
	page.container.querySelector<HTMLElement>(".messages [data-approval]");
const twin = () =>
	page.container.querySelector<HTMLElement>("aside [data-approval]");
const waiting = () => page.container.querySelector("output")?.textContent;
function Surface({ watch }: { watch: boolean }) {
	const approvals = useSelector((state) => state.approvals);
	const card = useApproval(watch ? op.ref : undefined);
	const rows = useWaiting();
	return (
		<ConfigContext.Provider
			value={{ panes: ["rooms"], title: "Console", timeZone: "UTC" }}
		>
			<RoomLog
				roomKey={room}
				enterAfter={undefined}
				quotable={false}
				approvals={approvals}
			/>
			<aside>
				{card ? <ExactApprovalCard card={card} timeZone="UTC" /> : null}
			</aside>
			<output>{rows.length}</output>
		</ConfigContext.Provider>
	);
}
beforeAll(async () => {
	page = await openPage();
	await loadKit();
});
beforeEach(() => {
	writes = [];
	setConnection(
		partial<AppConnection>({
			send(frame) {
				writes.push(frame);
				return true;
			},
		}),
	);
	const spy = spyOn(globalThis, "fetch").mockImplementation((async (
		path,
		init,
	) => {
		if (init?.method === "POST") throw new Error("unexpected write");
		return path === "api/approvals"
			? serve()
			: new Response(null, { status: 404 });
	}) as typeof fetch);
	restore = () => spy.mockRestore();
});
afterEach(async () => {
	await page.render(null);
	const { approvals: _offer, ...plain } = ready;
	store.dispatch({ ...plain, principal: crypto.randomUUID() });
	restore();
	setConnection(undefined);
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});

test("404 and 503 disable both choices but keep a native card, its open details and waiting entry until a good list", async () => {
	serve = () => Response.json(ordinary);
	await actions(ready, { type: "prompt", room, prompt });
	await page.render(<Surface watch={false} />);
	const node = local(),
		details = node?.querySelector("details");
	if (!node || !details) throw new Error("no native card");
	const buttons = [...node.querySelectorAll("button")];
	expect(buttons.map((b) => b.disabled)).toEqual([false, false]);
	details.open = true;
	for (const status of [404, 503]) {
		serve = () => new Response(null, { status });
		await actions({ type: "changed" });
		expect(local() === node).toBe(true);
		expect(details.open).toBe(true);
		expect(waiting()).toBe("1");
		expect(buttons.map((b) => b.disabled)).toEqual([true, true]);
		await page.act(() => {
			for (const button of buttons) button.click();
		});
		expect(writes).toEqual([]);
	}
	serve = () => Response.json(ordinary);
	await actions({ type: "approvals_changed" });
	expect(local() === node).toBe(true);
	expect(details.open).toBe(true);
	expect(buttons.map((b) => b.disabled)).toEqual([false, false]);
	await page.click(buttons[1] ?? null);
	expect(writes).toEqual([
		{ type: "approval", approved: true, prompt: prompt.id },
	]);
});

test("every content-free signal keeps both exact views, native details and counts through a held recheck", async () => {
	serve = () => Response.json(list);
	await actions(
		ready,
		{ type: "prompt", room, prompt },
		{ type: "prompt", room, prompt: other },
	);
	await page.render(<Surface watch />);
	const native = local(),
		main = exact(),
		dialog = twin();
	const details = [native, main, dialog].map((el) =>
		el?.querySelector("details"),
	);
	for (const detail of details) {
		if (!detail) throw new Error("missing details");
		detail.open = true;
	}
	const unchanged = () => {
		expect(local() === native).toBe(true);
		expect(exact() === main).toBe(true);
		expect(twin() === dialog).toBe(true);
		expect(details.every((el) => el?.open && el.isConnected)).toBe(true);
		expect(waiting()).toBe("2");
	};
	const signals: Action[] = [
		{ type: "changed" },
		{ type: "room_changed", room },
		{ type: "list_changed", kind: "rooms" },
		{ type: "task_status_changed" },
		{ type: "approvals_changed" },
	];
	for (const signal of signals) {
		const held = Promise.withResolvers<Response>();
		let calls = 0;
		serve = () => {
			calls++;
			return held.promise;
		};
		await actions(signal);
		expect(calls).toBe(1);
		unchanged();
		await page.act(() => held.resolve(Response.json(list)));
		unchanged();
	}
	serve = () => Response.json(ordinary);
	await actions({ type: "approvals_changed" });
	expect(exact()).toBeNull();
	expect(twin()).toBeNull();
	expect(waiting()).toBe("1");
});

test("a replay storm cannot starve the first list: one read runs, one trails, and a login change still wins", async () => {
	const first = Promise.withResolvers<Response>(),
		last = Promise.withResolvers<Response>();
	let reads = 0;
	serve = () => (++reads === 1 ? first.promise : last.promise);
	await actions(ready);
	await page.render(<Surface watch />);
	for (let n = 0; n < 6; n++)
		await actions(
			{ type: "task_status_changed" },
			{ type: "prompt", room, prompt: other },
		);
	expect(reads).toBe(1);
	await page.act(() => first.resolve(Response.json(list)));
	expect(reads).toBe(2);
	expect(exact()).not.toBeNull();
	expect(twin()).not.toBeNull();
	expect(waiting()).toBe("1");
	serve = () => Response.json({ cards: [], native: [] });
	await actions({ ...ready, principal: "next" });
	await page.act(() => last.resolve(Response.json(list)));
	expect(exact()).toBeNull();
	expect(twin()).toBeNull();
	expect(waiting()).toBe("0");
});

test("a socket close drops negotiated counts, not readable frames or questions; replay alone grants nothing", async () => {
	let socket: Socket | undefined;
	class Socket {
		onclose?: (event: { code: number }) => void;
		constructor() {
			socket = this;
		}
		close() {
			socket = undefined;
		}
	}
	const original = globalThis.WebSocket;
	Reflect.set(globalThis, "WebSocket", Socket);
	const connection = new AppConnection(
		APP_PROTOCOL,
		document.baseURI,
		APPROVAL_PROTOCOL,
	);
	const question = {
		id: crypto.randomUUID(),
		kind: "ask",
		title: "Question",
		question: "When?",
		multi: false,
		allowOther: true,
	} as const;
	const replay: Action[] = [
		{ type: "prompt", room, prompt },
		{ type: "prompt", room, prompt: other },
		{ type: "prompt", room, prompt: { ...question, options: [] } },
	];
	const disabled = () =>
		[...(local()?.querySelectorAll("button") ?? [])].map((b) => b.disabled);
	try {
		connection.start();
		serve = () => Response.json(list);
		await actions(ready, ...replay);
		await page.render(<Surface watch={false} />);
		expect(waiting()).toBe("3");
		expect(disabled()).toEqual([false, false]);
		const before = local();
		await page.act(() => socket?.onclose?.({ code: 1006 }));
		expect(store.getState().connection).toBe("reconnecting");
		expect(store.getState().approvals?.native.size).toBe(0);
		expect(store.getState().approvals?.byRef.size).toBe(0);
		expect(waiting()).toBe("1");
		expect(local() === before).toBe(true);
		expect(disabled()).toEqual([true, true]);
		const held = Promise.withResolvers<Response>();
		serve = () => held.promise;
		await page.act(() => {
			window.dispatchEvent(new Event("online"));
		});
		await actions(ready, ...replay);
		expect(waiting()).toBe("1");
		expect(disabled()).toEqual([true, true]);
		await page.act(() => held.resolve(Response.json(ordinary)));
		expect(waiting()).toBe("2");
		expect(disabled()).toEqual([false, false]);
		await actions({
			type: "prompt_closed",
			prompt: prompt.id,
			outcome: "declined",
		});
		expect(waiting()).toBe("1");
		expect(writes).toEqual([]);
	} finally {
		await page.act(() => connection.stop());
		Reflect.set(globalThis, "WebSocket", original);
	}
});
