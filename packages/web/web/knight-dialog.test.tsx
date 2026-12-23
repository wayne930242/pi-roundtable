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
	APP_PROTOCOL_VERSION,
	type ApprovalDetail,
	type ApprovalSnapshot,
	type ConfigView,
	type ManagedApprovalView,
	type RoomView,
} from "../src/api-types.ts";
import { ZH_TW } from "../src/i18n/zh-tw.ts";
import { CampaignThread } from "./components/campaign-thread.tsx";
import { WaitingSheetHost } from "./components/waiting-sheet.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { api } from "./lib/api.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { loadBuiltInMessages } from "./lib/messages.ts";
import { blockNavigation, setRouting } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { openCards } from "./lib/tab-count.ts";
import { useGrant } from "./lib/task-grant.ts";
import { closeWaitingList } from "./lib/waiting.ts";
import { RoomPage } from "./pages/room.tsx";
import { TaskWorkspace } from "./pages/task-workspace.tsx";

const a = "app:agent.a",
	b = "app:agent.b",
	child = "app:thread.child";
const room = (key: string): RoomView => ({
	key,
	name: key,
	displayName: "Same name",
	kind: "agent",
	home: false,
	readOnly: false,
	mode: { yolo: false, longRunning: false },
	typing: false,
	stoppable: false,
});
const config: ConfigView = {
	title: "Console",
	panes: ["rooms"],
	timeZone: "Asia/Taipei",
};
const op = (message: string, source = a): ManagedApprovalView => ({
	kind: "managed",
	ref: crypto.randomUUID(),
	generation: crypto.randomUUID(),
	target: crypto.randomUUID(),
	phase: "open",
	presenter: "Knight",
	requester: "Reader",
	message,
	at: new Date().toISOString(),
	expiresAt: new Date(Date.now() + 60_000).toISOString(),
	origin: { kind: "web", room: source, seat: "a", turnId: "turn" },
});
let page: TestPage;
let snapshot: ApprovalSnapshot;
let first: ManagedApprovalView;
let post: (url: string) => Response | Promise<Response>;
const details = new Map<string, ApprovalDetail>();
const writes: { url: string; body: unknown }[] = [];
const sent: unknown[] = [];
let restore: () => void;
const ready = (principal = "owner") =>
	store.dispatch({
		type: "ready",
		principal,
		protocol: APP_PROTOCOL_VERSION,
		name: "Reader",
		approvals: true,
		uploads: { perMessage: 3, maxBytes: 10000 },
	});
const find = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
const dialog = () => find("dialog[open]");
const chip = () => find(".waiting-chip");
const action = (name: string) =>
	[...(dialog()?.querySelectorAll("button") ?? [])].find(
		(button) => button.textContent === name,
	) ?? null;
const settle = (ms = 45) => page.act(() => Bun.sleep(ms));
async function mount(key = a) {
	await page.render(
		<ConfigContext.Provider value={config}>
			<RoomPage roomKey={key} />
			<WaitingSheetHost />
		</ConfigContext.Provider>,
	);
	await settle();
}
beforeAll(async () => {
	page = await openPage();
	setRouting(undefined);
	setConnection(
		partial<AppConnection>({
			send: (frame) => {
				sent.push(frame);
				return true;
			},
			focus: () => undefined,
		}),
	);
	await Promise.all([
		import("./components/waiting-chip.tsx"),
		import("./components/host-ui.tsx"),
	]);
});
afterAll(async () => {
	setConnection(undefined);
	await page.unmount();
	await releaseDom();
});
beforeEach(async () => {
	window.innerWidth = 390;
	window.history.replaceState(
		{ rtWork: "work" },
		"",
		`/#/room/${encodeURIComponent(a)}`,
	);
	first = op("Send one notice");
	snapshot = { cards: [first], native: [] };
	writes.length = sent.length = 0;
	details.clear();
	post = () => new Response(null, { status: 404 });
	const messages = spyOn(api, "messages").mockResolvedValue({
		messages: [],
		more: false,
		cards: [],
	});
	const commands = spyOn(api, "roomCommands").mockResolvedValue({
		commands: [],
	});
	const upload = spyOn(api, "upload").mockResolvedValue({
		id: "proof",
		name: "notes.txt",
		type: "text/plain",
		size: 5,
	});
	const fetch = spyOn(globalThis, "fetch").mockImplementation((async (
		url,
		init: RequestInit = {},
	) => {
		const path = String(url);
		if (path === "api/approvals") return Response.json(snapshot);
		if (path === "api/tasks/entry/campaign-history/latest")
			return Response.json({
				...latest,
				number: 2,
				startedAt: at,
				title: "Notes",
				closed: false,
				preview: "Notes",
				total: 2,
				closing: null,
			});
		if (init.method === "POST") {
			writes.push({ url: path, body: JSON.parse(String(init.body)) });
			return post(path);
		}
		const card = details.get(path.slice("api/approvals/".length));
		return card ? Response.json(card) : new Response(null, { status: 404 });
	}) as typeof globalThis.fetch);
	restore = () => {
		fetch.mockRestore();
		upload.mockRestore();
		messages.mockRestore();
		commands.mockRestore();
	};
	await page.act(() => {
		ready();
		store.dispatch({
			type: "rooms_loaded",
			rooms: [room(a), room(b), { ...room(child), kind: "thread", parent: a }],
		});
	});
});
afterEach(async () => {
	await page.act(() => closeWaitingList());
	await settle();
	await page.render(null);
	store.dispatch({
		type: "ready",
		principal: crypto.randomUUID(),
		protocol: APP_PROTOCOL_VERSION,
		name: "Next",
		uploads: { perMessage: 0, maxBytes: 0 },
	});
	restore();
	await loadBuiltInMessages(undefined);
});

test("the knight's notification opens the exact no-slot operation in place and answers once", async () => {
	await mount();
	const url = location.href;
	expect(store.getState().approvals?.open.map((c) => c.ref)).toEqual([
		first.ref,
	]);
	expect(find("[data-card], [data-approval]")).toBeNull();
	expect(chip()?.textContent).toBe("1 card waiting for an answer");
	await page.click(chip());
	expect(
		dialog()?.querySelector("[data-approval]")?.getAttribute("data-approval"),
	).toBe(first.ref);
	expect(dialog()?.textContent).toContain(first.message);
	expect(openCards(store.getState())).toBe(1);
	expect(action("Decline")?.disabled).toBe(false);
	expect(action("Stop operation")?.disabled).toBe(false);
	const receipt: ManagedApprovalView = {
		...first,
		phase: "queued",
		decision: { choice: "approve", at: new Date().toISOString() },
	};
	post = () => Response.json(receipt);
	await page.click(action("Approve once"));
	expect(writes).toEqual([
		{
			url: `api/approvals/${first.ref}/decision`,
			body: {
				generation: first.generation,
				choice: "approve",
				requestId: expect.any(String),
			},
		},
	]);
	expect(dialog()?.textContent).toContain("Approval is not a result");
	expect(chip()).toBeNull();
	expect(sent).toEqual([]);
	expect(location.href).toBe(url);
});

const refresh = () =>
	page.act(() => store.dispatch({ type: "approvals_changed" }));
const selected = () =>
	dialog()?.querySelector("[data-approval]")?.getAttribute("data-approval");
const rows = () => [
	...(dialog()?.querySelectorAll(".waiting-list button") ?? []),
];
const header = () => find(".waiting-button");
const close = async () => {
	await page.click(find("dialog[open] .sheet-head button"));
	await settle(280);
};

test("one scoped picker joins the original once and retains questions but not denied replay or a namesake", async () => {
	const linked = op("From the thread", child),
		id = crypto.randomUUID();
	const frame = {
		id,
		kind: "approval",
		title: "Upload notes",
		purpose: "action",
		message: linked.message,
		at: linked.at,
	} as const;
	snapshot = {
		cards: [first, first, { ...linked, prompt: id, frame }, op("Elsewhere", b)],
		native: [
			{ prompt: id, kind: "managed", canDecide: true },
			{ prompt: "denied", kind: "ordinary", canDecide: false },
		],
	};
	await page.act(() => {
		store.dispatch({ type: "prompt", room: child, prompt: frame });
		store.dispatch({
			type: "prompt",
			room: a,
			prompt: { ...frame, id: "denied", title: "Invisible" },
		});
		store.dispatch({
			type: "prompt",
			room: a,
			prompt: {
				kind: "ask",
				id: "ask",
				title: "Question",
				question: "Why?",
				multi: false,
				allowOther: true,
				options: [],
			},
		});
	});
	await refresh();
	await mount();
	expect(openCards(store.getState())).toBe(4);
	expect(header()?.textContent).toBe("4");
	expect(chip()?.textContent).toContain("3 cards");
	await page.click(chip());
	expect(rows()).toHaveLength(3);
	expect(dialog()?.textContent).not.toContain("Elsewhere");
	expect(dialog()?.textContent).not.toContain("Invisible");
	expect(dialog()?.textContent).toContain("Question");
	await page.click(
		rows().find((row) => row.textContent.includes("Send one notice")) ?? null,
	);
	expect(selected()).toBe(first.ref);
	await page.click(find(".approval-next button"));
	expect(selected()).toBe(linked.ref);
	await close();
	await page.click(header());
	expect(rows()).toHaveLength(4);
	expect(dialog()?.textContent).toContain("Elsewhere");
	expect(writes).toEqual([]);
});

for (const phone of [true, false])
	test(`a competing decision retains the receipt, not a new decision (${phone ? "phone zh-TW" : "desktop en"})`, async () => {
		window.innerWidth = phone ? 390 : 1440;
		if (phone) await loadBuiltInMessages("zh-TW");
		const other = op("Upload notes");
		snapshot.cards.push(other);
		await refresh();
		await mount();
		await page.click(chip());
		await page.click(
			rows().find((row) => row.textContent.includes(first.message)) ?? null,
		);
		const label = (key: string) =>
			phone ? (ZH_TW[key] ?? "missing translation") : key;
		expect(action(label("Approve once"))?.disabled).toBe(false);
		const hint = dialog()?.querySelector(".close-hint");
		expect(hint?.textContent).toBe(label("Closing leaves this card waiting."));
		expect(
			dialog()?.querySelector(".close-hint, .actions")?.className,
		).toContain("close-hint");
		snapshot.cards = [other];
		details.set(first.ref, {
			...first,
			phase: "queued",
			decision: { choice: "approve", at: first.at },
		});
		await refresh();
		expect(selected()).toBe(first.ref);
		expect(action(label("Decline"))).toBeNull();
		expect(action(label("Approve once"))).toBeNull();
		expect(dialog()?.querySelector(".close-hint")).toBeNull();
		expect(dialog()?.textContent).toContain(label("Approved"));
		expect(dialog()?.textContent).toContain(
			label("Approval is not a result. Check the source for the outcome."),
		);
		expect(header()?.textContent).toBe("1");
		expect(find(".approval-next")?.textContent).toContain(other.message);
		await page.click(find(".approval-next button"));
		expect(selected()).toBe(other.ref);
		expect(writes).toEqual([]);
	});

test("lost access or a replacement never offers another card in the open dialog", async () => {
	await mount();
	await page.click(chip());
	const next = op("Replacement");
	snapshot.cards = [next];
	await refresh();
	expect(dialog()?.textContent).toContain("No longer available");
	expect(dialog()?.textContent).not.toContain(first.message);
	expect(dialog()?.textContent).not.toContain(next.message);
	expect(selected()).toBeUndefined();
	await close();
	await page.click(chip());
	expect(selected()).toBe(next.ref);
	await page.act(() =>
		store.dispatch({ type: "connection", status: "reconnecting" }),
	);
	expect(dialog()?.textContent).not.toContain(next.message);
	expect(action("Decline")).toBeNull();
	await page.act(() => ready("new"));
	await settle();
	expect(dialog()).toBeNull();
	expect(writes).toEqual([]);
});

test("a dialog and an inline card share a decision lock and exact independent Stop", async () => {
	const id = crypto.randomUUID();
	first = op("Confirm the upload");
	const frame = {
		id,
		kind: "approval",
		purpose: "action",
		title: "One",
		message: first.message,
		at: first.at,
		wording: {
			approve: "Send",
			decline: "Skip",
			approved: "Allowed",
			declined: "Skipped",
			footer: "Only this request",
		},
	} as const;
	snapshot = {
		cards: [{ ...first, prompt: id, frame }],
		native: [{ prompt: id, kind: "managed", canDecide: true }],
	};
	await page.act(() =>
		store.dispatch({ type: "prompt", room: a, prompt: frame }),
	);
	await mount();
	await page.click(header());
	await settle();
	const pending = Promise.withResolvers<Response>();
	post = () => pending.promise;
	expect(document.querySelectorAll(".close-hint")).toHaveLength(1);
	expect(dialog()?.querySelector(".close-hint")).not.toBeNull();
	await page.click(action("Skip"));
	const buttons = [
		...document.querySelectorAll<HTMLButtonElement>("[data-approval] button"),
	];
	expect(
		buttons.filter((el) => el.textContent === "Send" && el.disabled),
	).toHaveLength(2);
	expect(
		buttons.filter((el) => el.textContent === "Skip" && el.disabled),
	).toHaveLength(2);
	expect(writes[0]?.body).toMatchObject({
		choice: "decline",
		generation: first.generation,
	});
	await page.click(action("Stop operation"));
	expect(writes[1]).toMatchObject({
		url: `api/approvals/${first.ref}/stop`,
		body: { target: first.target, generation: first.generation },
	});
	expect(action("Stop operation")?.disabled).toBe(true);
	snapshot.cards = [];
	const receipt = {
		...first,
		phase: "cancelled" as const,
		stoppedAt: first.at,
	};
	details.set(first.ref, receipt);
	await page.act(() => {
		pending.resolve(Response.json(receipt));
	});
	expect(action("Stop operation")).toBeNull();
	expect(writes).toHaveLength(2);
	expect(sent).toEqual([]);
});

test("dismissals never decline, move the draft or consume a navigation guard", async () => {
	await mount();
	const url = location.href,
		scroll = find(".room-scroll"),
		draft = page.container.querySelector("textarea");
	if (!scroll || !draft) throw new Error("Missing conversation");
	scroll.scrollTop = 83;
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(draft),
			"value",
		)?.set?.call(draft, "Still editing");
		draft.dispatchEvent(new Event("input", { bubbles: true }));
	});
	const input = find('input[type="file"]');
	if (!input) throw new Error("Missing attachment input");
	await page.act(() => {
		Object.defineProperty(input, "files", {
			value: [new File(["notes"], "notes.txt")],
		});
		input.dispatchEvent(new Event("change", { bubbles: true }));
	});
	const attachment = find('.attached-chip[data-state="ready"]');
	expect(attachment?.textContent).toContain("notes.txt");
	const messages = store.getState().rooms[a]?.messages;
	let asked = 0;
	const release = blockNavigation(() => {
		asked++;
	});
	try {
		for (const method of ["close", "cancel", "backdrop", "back", "swipe"]) {
			draft.focus();
			await page.click(chip());
			expect(selected()).toBe(first.ref);
			if (method === "close") await close();
			if (method === "back") await page.act(() => history.back());
			if (method === "backdrop") await page.click(dialog());
			if (method === "cancel")
				await page.act(() => {
					dialog()?.dispatchEvent(new Event("cancel", { cancelable: true }));
				});
			if (method === "swipe")
				await page.act(() => {
					const head = find(".sheet-head");
					if (!head) throw new Error("Missing grab area");
					Reflect.set(head, "setPointerCapture", () => {});
					for (const type of ["pointerdown", "pointermove", "pointerup"])
						head.dispatchEvent(
							new PointerEvent(type, {
								bubbles: true,
								clientY: type === "pointerdown" ? 5 : 155,
								pointerId: 1,
							}),
						);
				});
			await settle(280);
			expect(dialog()).toBeNull();
			expect(history.state).toEqual({ rtWork: "work", rtGuard: true });
			expect(asked).toBe(0);
			expect(location.href).toBe(url);
			expect(document.activeElement).toBe(draft);
			expect(scroll.scrollTop).toBe(83);
			expect(draft.value).toBe("Still editing");
			expect(find('.attached-chip[data-state="ready"]')).toBe(attachment);
			expect(store.getState().rooms[a]?.messages).toBe(messages);
			expect(sent).toEqual([]);
			expect(writes).toEqual([]);
		}
		await page.act(() => history.back());
		await settle();
		expect(asked).toBe(1);
	} finally {
		release();
	}
});

test("the task button follows the current owner, task, conversation and assignment, not its knight's name", async () => {
	const target = {
		taskId: "task",
		conversationId: "here",
		assignmentVersion: 3,
	};
	const agent = { name: "Same name" };
	const chat = {
		...target,
		agent,
		title: "Notes",
		state: "waiting" as const,
		preview: "",
		updated: "now",
		messageCount: 1,
	};
	const origin = {
		kind: "task" as const,
		...target,
		agent: "a",
		owner: "owner",
		team: "team",
		turnId: "turn",
	};
	first = op("From the task");
	const exact = { ...first, origin };
	snapshot.cards = [
		exact,
		...[
			{ assignmentVersion: 4 },
			{ taskId: "other" },
			{ conversationId: "there" },
			{ owner: "else" },
		].map((diff) => ({ ...op("Not here"), origin: { ...origin, ...diff } })),
	];
	await refresh();
	await mount();
	expect(chip()).toBeNull();
	await page.render(
		<ConfigContext.Provider value={config}>
			<TaskWorkspace
				viewer="manager"
				mainLabel="Home"
				tasks={[
					{
						id: "task",
						title: "Notes",
						status: "open",
						assignmentVersion: 3,
						updated: "now",
						assignee: agent,
						conversations: [chat],
					},
				]}
				selection={target}
				history={{ ...target, messages: [] }}
				onAction={() => {}}
				onSend={() => false}
			/>
			<WaitingSheetHost />
		</ConfigContext.Provider>,
	);
	expect(find(".task-waiting")?.textContent).toContain("1 card");
	await page.click(find(".task-waiting"));
	expect(selected()).toBe(first.ref);
	snapshot.cards = snapshot.cards.slice(1);
	await refresh();
	expect(find(".task-waiting")).toBeNull();
	expect(dialog()?.textContent).not.toContain(first.message);
	expect(find(".approval-next")).toBeNull();
});

const at = new Date().toISOString();
const latest = {
	agent: "a",
	taskId: "entry",
	conversationId: "latest",
	assignmentVersion: 1,
	createdAt: at,
};
const base = {
	id: "entry",
	version: 1,
	assignee: "a",
	assignmentVersion: 1,
	createdAt: at,
	updatedAt: at,
	title: "Notes",
	description: "",
	progress: "",
	handoff: "",
	status: "open" as const,
	sessions: [latest],
};
const cause = {};
function Campaign() {
	const { grant } = useGrant("owner");
	return (
		<CampaignThread
			grant={grant}
			cause={cause}
			task={base}
			cid={latest.conversationId}
			action={() => {}}
			retry={() => {}}
			supportsStanding={false}
			chat={{
				...latest,
				agent: { name: latest.agent },
				title: "Campaign",
				updated: "now",
				state: "waiting",
				preview: "",
				messageCount: 0,
			}}
			history={{ ...latest, messages: [] }}
			read={0}
		/>
	);
}

test("the exact open campaign shows its scoped operation independently of the general room", async () => {
	const card = {
		...op("Check the campaign"),
		origin: {
			kind: "task" as const,
			...latest,
			team: "team",
			owner: "owner",
			turnId: "turn",
		},
	};
	snapshot.cards.push(card);
	await refresh();
	await page.render(
		<ConfigContext.Provider value={config}>
			<Campaign />
			<WaitingSheetHost />
		</ConfigContext.Provider>,
	);
	await settle();
	expect(find(".campaign-thread .task-waiting")?.textContent).toContain(
		"1 card",
	);
	await page.click(find(".task-waiting"));
	expect(selected()).toBe(card.ref);
	expect(dialog()?.textContent).not.toContain(first.message);
});

test("a late expiry cannot turn dismissal or a fresh issue into consent", async () => {
	await mount();
	await page.click(chip());
	const successor = op(first.message);
	snapshot.cards = [successor];
	details.set(first.ref, { ...first, phase: "expired" });
	await refresh();
	expect(dialog()?.textContent).toContain("Expired");
	expect(action("Approve once")).toBeNull();
	expect(action("Stop operation")).toBeNull();
	expect(find(".approval-next")).toBeNull();
	await close();
	await page.click(chip());
	expect(selected()).toBe(successor.ref);
	expect(action("Approve once")?.disabled).toBe(false);
	expect(writes).toHaveLength(0);
});
