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
	type ApprovalSnapshot,
	type ManagedApprovalView,
	type RoomView,
} from "../src/api-types.ts";
import { RoomChat } from "./components/room-chat.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { api } from "./lib/api.ts";
import { store } from "./lib/app-store.ts";
import { waitingIndex } from "./lib/approval-index.ts";
import { ConfigContext } from "./lib/config.ts";
import { loadKit } from "./lib/kit.ts";
import { AppConnection, setConnection } from "./lib/socket.ts";

const primary: RoomView = {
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
const source = "app:agent.other";
const operation = (message: string, offset: number) =>
	({
		kind: "managed",
		ref: crypto.randomUUID(),
		generation: crypto.randomUUID(),
		target: crypto.randomUUID(),
		presenter: "Knight",
		requester: "Reader",
		message,
		phase: "open",
		at: new Date(Date.now() - offset).toISOString(),
		expiresAt: new Date(Date.now() + 600000).toISOString(),
		origin: {
			kind: "web",
			room: source,
			seat: "other",
			turnId: crypto.randomUUID(),
		},
	}) satisfies ManagedApprovalView;
const ready = (principal = "owner") =>
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		approvals: true,
		principal,
		name: "Viewer",
		uploads: { perMessage: 0, maxBytes: 0 },
	});
let page: TestPage;
let list: ApprovalSnapshot;
let detail: (path: string) => Promise<Response>;
let restore: () => void;
let writes: string[];
const refresh = () =>
	page.act(() => store.dispatch({ type: "approvals_changed" }));
const slots = () => [
	...page.container.querySelectorAll<HTMLElement>(
		".messages > [data-approval-slot]",
	),
];
async function mount(native = false) {
	await page.act(() => {
		ready();
		store.dispatch({ type: "rooms_loaded", rooms: [primary] });
	});
	await page.render(
		<ConfigContext.Provider
			value={{
				title: "Console",
				panes: ["rooms"],
				timeZone: "UTC",
				app: { protocol: APP_PROTOCOL, surface: "app", openCoordinator: true },
			}}
		>
			<RoomChat
				primary
				roomKey={primary.key}
				name="Guide"
				composer={() => null}
			/>
			{native && (
				<RoomChat roomKey={source} name="Knight" composer={() => null} />
			)}
		</ConfigContext.Provider>,
	);
}
function measure(slot: HTMLElement, height: number) {
	const article = slot.querySelector("article");
	if (!article) throw new Error("Missing mounted operation");
	article.getBoundingClientRect = () => new DOMRect(0, 0, 320, height);
	return article;
}
function reserved(slot: HTMLElement, height: number) {
	const loading = slot.querySelector("article");
	expect(loading?.textContent).toBe("Loading…");
	expect(loading?.hasAttribute("inert")).toBe(true);
	expect(loading?.style.height).toBe(`${height}px`);
	expect(
		slot.querySelector("[data-approval], button, details, a, input"),
	).toBeNull();
	expect(slot.innerHTML).not.toContain("private operation");
}
beforeAll(async () => {
	page = await openPage();
	setConnection(new AppConnection(APP_PROTOCOL));
	await Promise.all([loadKit(), import("./components/host-ui.tsx")]);
});
beforeEach(() => {
	list = { cards: [], native: [] };
	writes = [];
	detail = async () => new Response(null, { status: 404 });
	const messages = spyOn(api, "messages").mockResolvedValue({
		messages: [],
		cards: [],
		more: false,
	});
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
		url,
		init,
	) => {
		const path = String(url);
		if (init?.method === "POST") {
			writes.push(path);
			throw new Error("Lost acknowledgement");
		}
		if (path === "api/approvals") return Response.json(list);
		if (path.startsWith("api/approvals/")) return detail(path);
		return new Response(null, { status: 404 });
	}) as typeof fetch);
	restore = () => {
		messages.mockRestore();
		fetchSpy.mockRestore();
	};
});
afterEach(async () => {
	await page.render(null);
	store.dispatch({ type: "connection", status: "reconnecting" });
	restore();
});
afterAll(async () => {
	setConnection(undefined);
	await page.unmount();
	await releaseDom();
});

for (const answer of ["local", "other tab"]) {
	test(`primary timeline: ${answer} keeps the same inert slot between operation and receipt`, async () => {
		const first = operation("private operation", 1000),
			second = operation("Adjacent", 0);
		list.cards = [first, second];
		await mount();
		const [slot, neighbor] = slots();
		if (!slot || !neighbor) throw new Error("Missing primary slots");
		const article = measure(slot, 423.375);
		const decline = [...article.querySelectorAll("button")].find(
			(el) => el.textContent === "Decline",
		);
		if (!decline) throw new Error("No decision control");
		const held = Promise.withResolvers<void>();
		detail = async () => {
			await held.promise;
			return Response.json({ ...first, phase: "declined" });
		};
		try {
			if (answer === "local") await page.click(decline);
			else {
				list.cards = [second];
				await refresh();
			}
			expect(slots()[0] === slot).toBe(true);
			expect(slots()[1] === neighbor).toBe(true);
			reserved(slot, 423.375);
			expect(article.isConnected).toBe(false);
			expect(waitingIndex(store.getState()).map((row) => row.id)).toEqual([
				second.ref,
			]);
			expect(neighbor.textContent).toContain("Adjacent");
			decline.click();
			expect(writes).toEqual(
				answer === "local" ? [`api/approvals/${first.ref}/decision`] : [],
			);
		} finally {
			await page.act(() => held.resolve());
		}
		expect(slots()[0] === slot).toBe(true);
		expect(slot.textContent).toContain("Declined");
		expect(slot.querySelector("article")?.style.height).toBe("");
		expect(slot.querySelector("button, [inert]")).toBeNull();
	});
}

test("the primary slot also survives a server-open reply past the local deadline, but not a second one", async () => {
	const op = operation("private operation", 0);
	list.cards = [op];
	await mount();
	const [slot] = slots();
	if (!slot) throw new Error("Missing primary slot");
	measure(slot, 321);
	const now = spyOn(Date, "now").mockReturnValue(Date.parse(op.expiresAt) + 1);
	detail = async () => Response.json(op);
	try {
		await refresh();
		expect(slots()[0] === slot).toBe(true);
		reserved(slot, 321);
		await refresh();
		expect(slots()).toHaveLength(0);
		expect(waitingIndex(store.getState())).toEqual([]);
		expect(writes).toEqual([]);
	} finally {
		now.mockRestore();
	}
});

test("a refusal removes only that pending slot before an unrelated detail settles", async () => {
	const op = operation("private operation", 1000),
		neighbor = operation("Neighbor", 0);
	list.cards = [op, neighbor];
	await mount();
	const [a, b] = slots();
	if (!a || !b) throw new Error("Missing primary slots");
	measure(a, 323);
	measure(b, 330);
	const refused = Promise.withResolvers<void>();
	const held = Promise.withResolvers<void>();
	list.cards = [];
	detail = async (path) => {
		if (path.endsWith(op.ref)) {
			await refused.promise;
			return new Response(null, { status: 404 });
		}
		await held.promise;
		return Response.json({ ...neighbor, phase: "expired" });
	};
	try {
		await refresh();
		reserved(a, 323);
		await page.act(() => refused.resolve());
		expect(a.isConnected).toBe(false);
		reserved(b, 330);
	} finally {
		await page.act(() => {
			refused.resolve();
			held.resolve();
		});
	}
	expect(slots()).toHaveLength(1);
	expect(b.textContent).toContain("Expired");
});

for (const loss of ["denied", "disconnect", "principal"]) {
	test(`a pending primary slot does not survive ${loss} or a stale reply`, async () => {
		const op = operation("private operation", 0);
		list.cards = [op];
		await mount();
		const [slot] = slots();
		if (!slot) throw new Error("Missing slot");
		measure(slot, 311);
		list.cards = [];
		const held = Promise.withResolvers<void>();
		detail = async () => {
			await held.promise;
			return loss === "denied"
				? new Response(null, { status: 403 })
				: Response.json({ ...op, phase: "declined" });
		};
		try {
			await refresh();
			expect(slots()).toHaveLength(1);
			reserved(slot, 311);
			expect(page.container.textContent).not.toContain("No messages yet");
			if (loss !== "denied") {
				await page.act(() =>
					loss === "principal"
						? ready("next")
						: store.dispatch({ type: "connection", status: "reconnecting" }),
				);
				expect(slots()).toHaveLength(0);
			}
		} finally {
			await page.act(() => held.resolve());
		}
		expect(slots()).toHaveLength(0);
		expect(page.container.textContent).not.toContain(op.message);
		expect(store.getState().approvals?.inline.size).toBe(0);
	});
}

test("a closed native prompt never falls through to stale room wording or controls during verification", async () => {
	const prompt = crypto.randomUUID();
	const frame = {
		id: prompt,
		kind: "approval",
		title: "Review",
		purpose: "action",
		message: "private operation",
	} as const;
	const op = { ...operation(frame.message, 0), prompt, frame };
	list = {
		cards: [op],
		native: [{ prompt, kind: "managed", canDecide: true }],
	};
	await mount(true);
	await page.act(() =>
		store.dispatch({ type: "prompt", room: source, prompt: frame }),
	);
	const rows = [
		...page.container.querySelectorAll<HTMLElement>(".messages > .slot"),
	];
	expect(rows).toHaveLength(2);
	for (const [i, row] of rows.entries()) measure(row, 300 + i);
	const held = Promise.withResolvers<void>();
	list = { cards: [], native: [] };
	detail = async () => {
		await held.promise;
		return Response.json({ ...op, phase: "declined" });
	};
	try {
		await page.act(() =>
			store.dispatch({ type: "prompt_closed", prompt, outcome: "declined" }),
		);
		expect(page.container.textContent).not.toContain(frame.message);
		for (const [i, row] of rows.entries()) reserved(row, 300 + i);
	} finally {
		await page.act(() => held.resolve());
	}
	for (const row of rows) expect(row.textContent).toContain("Declined");
});
