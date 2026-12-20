import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	jest,
	spyOn,
	test,
} from "bun:test";
import {
	APP_PROTOCOL_VERSION,
	type ApprovalSnapshot,
	type ManagedApprovalView,
} from "../src/api-types.ts";
import { ZH_TW } from "../src/i18n/zh-tw.ts";
import WaitingChip from "./components/waiting-chip.tsx";
import { WaitingSheetHost } from "./components/waiting-sheet.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { waitingIndex } from "./lib/approval-index.ts";
import { ConfigContext } from "./lib/config.ts";
import { loadBuiltInMessages } from "./lib/messages.ts";
import { closeWaitingList, openNotification } from "./lib/waiting.ts";

const room = "app:agent.one";
const at = new Date().toISOString();
const title = "Knight wants to perform this action";
function operation(action: string) {
	const prompt = crypto.randomUUID();
	const message = `**${action}**\n-# \`internal_tool\`\n**key**: private-input`;
	return {
		kind: "managed",
		origin: { kind: "web", room, seat: "one", turnId: "private-turn" },
		phase: "open",
		ref: crypto.randomUUID(),
		generation: crypto.randomUUID(),
		target: crypto.randomUUID(),
		presenter: "Knight",
		requester: "Reader",
		at,
		expiresAt: new Date(Date.now() + 600000).toISOString(),
		message,
		prompt,
		frame: {
			kind: "approval",
			purpose: "action",
			id: prompt,
			at,
			title,
			message,
			approval: {
				action,
				tool: "internal_tool",
				input: { key: "private-input" },
				copy: { text: "private-copy" },
			},
		},
	} satisfies ManagedApprovalView;
}
const notice = operation("Notify the club of the room change");
const handout = operation("Upload the December handout");
const snapshot = (...cards: ManagedApprovalView[]): ApprovalSnapshot => ({
	cards,
	native: cards.flatMap(({ prompt }) =>
		prompt ? [{ prompt, kind: "managed" as const, canDecide: true }] : [],
	),
});
const empty = () => Response.json(snapshot());
const missing = () => new Response(null, { status: 404 });
const approved = () =>
	Response.json({
		...notice,
		phase: "succeeded",
		decision: { choice: "approve", at },
	});
let page: TestPage;
let restore: () => void;
let list: () => Response | Promise<Response>;
let detail: () => Response | Promise<Response>;
let otherDetail: () => Response | Promise<Response>;
let post: () => Response | Promise<Response>;
const reads: string[] = [];
const writes: { path: string; body: unknown }[] = [];
const find = (selector: string) => page.container.querySelector(selector);
const dialog = () => find("dialog[open]");
const heading = () => find("dialog[open] .waiting-heading")?.textContent;
const selected = () =>
	find("dialog[open] [data-approval]")?.getAttribute("data-approval");
const rows = () => [...page.container.querySelectorAll(".waiting-list button")];
const press = (name: string) =>
	page.click(
		[...(dialog()?.querySelectorAll("button") ?? [])].find(
			(el) => el.textContent === name,
		) ?? null,
	);
const ready = () =>
	store.dispatch({
		type: "ready",
		principal: "viewer",
		name: "Reader",
		protocol: APP_PROTOCOL_VERSION,
		approvals: true,
		uploads: { perMessage: 0, maxBytes: 0 },
	});
const refresh = () =>
	page.act(() => store.dispatch({ type: "approvals_changed" }));
const closed = (outcome: "approved" | "declined" | "cancelled") =>
	page.act(() =>
		store.dispatch({ type: "prompt_closed", prompt: notice.prompt, outcome }),
	);
async function open(...cards: ManagedApprovalView[]) {
	list = () => Response.json(snapshot(...cards));
	await page.act(() => {
		ready();
		store.dispatch({ type: "prompt", prompt: notice.frame, room });
	});
	await page.render(
		<ConfigContext.Provider
			value={{ panes: ["rooms"], title: "Console", timeZone: "Asia/Taipei" }}
		>
			<WaitingChip roomKey={room} scroller={{ current: null }} loaded />
			<WaitingSheetHost />
		</ConfigContext.Provider>,
	);
	await page.click(find(".waiting-chip"));
}
function concealed(label: string) {
	expect(heading()).toBe(label);
	expect(dialog()?.getAttribute("aria-label")).toBe(label);
	expect(selected()).toBeUndefined();
	expect(find("dialog .waiting-content button")).toBeNull();
	expect(dialog()?.textContent).not.toContain(notice.frame.approval.action);
	expect(dialog()?.textContent).not.toContain("private-input");
}

beforeAll(async () => {
	page = await openPage();
	window.innerWidth = 390;
});
beforeEach(() => {
	reads.length = writes.length = 0;
	detail = otherDetail = post = missing;
	const get = spyOn(globalThis, "fetch").mockImplementation((async (
		url,
		init,
	) => {
		const path = String(url);
		if (init?.method === "POST") {
			writes.push({ path, body: JSON.parse(String(init.body)) });
			return post();
		}
		reads.push(path);
		if (path === "api/approvals") return list();
		return path === `api/approvals/${notice.ref}` ? detail() : otherDetail();
	}) as typeof fetch);
	restore = () => get.mockRestore();
});
afterEach(async () => {
	await page.act(() => {
		history.replaceState(null, "", location.href);
		closeWaitingList();
	});
	await page.render(null);
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal: crypto.randomUUID(),
		name: "Next",
		uploads: { perMessage: 0, maxBytes: 0 },
	});
	restore();
	await loadBuiltInMessages(undefined);
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});

test("the phone picker and switch use authorized action text, not the common title or the tool payload", async () => {
	await loadBuiltInMessages("zh-TW");
	await open(notice, handout);
	const names = rows().map(
		(button) => button.querySelector("strong")?.textContent,
	);
	expect(names.sort()).toEqual(
		[notice.frame.approval.action, handout.frame.approval.action].sort(),
	);
	for (const button of rows()) expect(button.textContent).toContain("Knight");
	for (const value of [
		title,
		"internal_tool",
		"private-",
		notice.ref,
		handout.target,
	])
		expect(dialog()?.textContent).not.toContain(value);
	await page.click(
		rows().find((el) => el.textContent.includes("Notify")) ?? null,
	);
	expect(selected()).toBe(notice.ref);
	const next = find(".approval-next button");
	expect(next?.textContent).toContain(handout.frame.approval.action);
	expect(next?.textContent).not.toContain("private-");
	await page.click(next);
	expect(selected()).toBe(handout.ref);
	expect(writes).toEqual([]);
});

test("an ordinary approval uses its readable action but a question keeps its title", async () => {
	await open(notice, handout);
	const ordinary = operation("Publish minutes");
	list = () => {
		const next = snapshot(notice, handout);
		next.native.push({
			prompt: ordinary.prompt,
			kind: "ordinary",
			canDecide: true,
		});
		return Response.json(next);
	};
	await page.act(() => {
		store.dispatch({ type: "prompt", room, prompt: ordinary.frame });
		store.dispatch({
			type: "prompt",
			room,
			prompt: {
				kind: "ask",
				id: "question",
				title: "Which room?",
				question: "Choose a room",
				options: [],
				multi: false,
				allowOther: true,
			},
		});
	});
	const labels = rows().map((el) => el.querySelector("strong")?.textContent);
	expect(labels).toContain("Which room?");
	expect(labels).toContain("Publish minutes");
	expect(dialog()?.textContent).not.toContain("private-input");
	expect(writes).toEqual([]);
});

test("equal action labels keep the exact bindings and the other-card button never reveals details", async () => {
	const twin = operation(notice.frame.approval.action);
	await open(notice, twin);
	expect(rows()).toHaveLength(2);
	await page.click(rows()[0] ?? null);
	const [a, b] = [notice.ref, twin.ref].sort();
	expect(selected()).toBe(a);
	expect(find(".approval-next button")?.textContent).toBe(
		`View “${notice.frame.approval.action}”`,
	);
	await page.click(find(".approval-next button"));
	expect(selected()).toBe(b);
	expect(writes).toEqual([]);
});

test("a generic multiline tool block is not an action name in either selector", async () => {
	const { prompt: _prompt, frame: _frame, ...other } = handout;
	await open(notice, {
		...other,
		message: "internal_tool(private-input)\r\nraw arguments",
	});
	expect(
		rows()
			.map((el) => el.querySelector("strong")?.textContent)
			.sort(),
	).toEqual(["Awaiting approval", notice.frame.approval.action].sort());
	await page.click(
		rows().find((el) => el.textContent.includes("Notify")) ?? null,
	);
	expect(find(".approval-next button")?.textContent).toBe(
		"View “Awaiting approval”",
	);
});

test("no-slot summaries do not copy the tool block into either button, even for long text", async () => {
	const {
		prompt: _prompt,
		frame: _frame,
		...plain
	} = operation(`Upload ${"a".repeat(600)}`);
	await open(notice, plain);
	const row = rows().find((el) => el.textContent.includes("Upload"));
	expect(row?.textContent).not.toContain("private-input");
	expect(row?.textContent.length).toBeLessThan(180);
	await page.click(rows().find((el) => el !== row) ?? null);
	const next = find(".approval-next button");
	expect(next?.textContent).toContain("Upload");
	expect(next?.textContent.length).toBeLessThan(180);
	expect(next?.textContent).not.toContain("internal_tool");
	await page.click(next);
	expect(selected()).toBe(plain.ref);
});

for (const [button, outcome, label] of [
	["Approve once", "approved", "Approved"],
	["Decline", "declined", "Declined"],
	["Stop operation", "cancelled", "Cancelled"],
	[undefined, "approved", "Approved"],
] as const) {
	test(`${button ?? "another tab"}: closing the native slot is neither a denial of access nor a receipt`, async () => {
		await open(notice);
		const ack = Promise.withResolvers<Response>();
		const heldList = Promise.withResolvers<void>();
		const receipt = Promise.withResolvers<Response>();
		post = () => ack.promise;
		// A fenced read and its replacement can overlap. Each fetch has its own body.
		list = () => heldList.promise.then(empty);
		detail = () => receipt.promise;
		const head = find("dialog .sheet-head");
		if (!head) throw new Error("Missing sheet heading");
		const seen = [heading()];
		const observer = new MutationObserver(() => seen.push(heading()));
		observer.observe(head, {
			subtree: true,
			characterData: true,
			childList: true,
		});
		try {
			if (button) await press(button);
			await closed(outcome);
			if (observer.takeRecords().length) seen.push(heading());
			concealed("Loading…");
			expect(find(".waiting-chip")).toBeNull();
			if (button) {
				const result =
					outcome === "cancelled"
						? {
								ref: notice.ref,
								generation: notice.generation,
								stoppedAt: at,
								phase: outcome,
							}
						: {
								...notice,
								phase: outcome === "approved" ? "queued" : "declined",
							};
				await page.act(() => ack.resolve(Response.json(result)));
				concealed("Loading…");
			}
			list = empty;
			await page.act(() => heldList.resolve());
			expect(reads).toContain(`api/approvals/${notice.ref}`);
			concealed("Loading…");
			await page.act(() =>
				receipt.resolve(
					outcome === "approved"
						? approved()
						: Response.json({ ...notice, phase: outcome }),
				),
			);
			expect(heading()).toBe(label);
			expect(selected()).toBe(notice.ref);
			expect(find("dialog .actions button")).toBeNull();
			expect(seen).toContain("Loading…");
			expect(seen).not.toContain("No longer available");
			expect(writes).toHaveLength(button ? 1 : 0);
			if (button)
				expect(writes[0]).toMatchObject({
					path: `api/approvals/${notice.ref}/${outcome === "cancelled" ? "stop" : "decision"}`,
					body: {
						generation: notice.generation,
						...(outcome === "cancelled"
							? { target: notice.target }
							: { choice: outcome === "approved" ? "approve" : "decline" }),
					},
				});
		} finally {
			observer.disconnect();
		}
	});
}

test("a fresh list missing the selection hides its controls while a competing reply is checked", async () => {
	await open(notice);
	const held = Promise.withResolvers<Response>();
	list = () => Response.json(snapshot(handout));
	detail = () => held.promise;
	await refresh();
	concealed("Loading…");
	await page.act(() => held.resolve(approved()));
	expect(heading()).toBe("Approved");
	expect(selected()).toBe(notice.ref);
	expect(find(".approval-next")).toBeNull();
	expect(writes).toEqual([]);
});

test("a denied selection does not keep loading behind an unrelated slow receipt", async () => {
	await open(notice, handout);
	const index = [notice.ref, handout.ref].sort().indexOf(notice.ref);
	await page.click(rows()[index] ?? null);
	const check = Promise.withResolvers<Response>();
	const held = Promise.withResolvers<Response>();
	list = empty;
	detail = () => check.promise;
	otherDetail = () => held.promise;
	try {
		await closed("declined");
		expect(reads).toContain(`api/approvals/${handout.ref}`);
		concealed("Loading…");
		await page.act(() => check.resolve(missing()));
		concealed("No longer available");
	} finally {
		await page.act(() => held.resolve(new Response(null, { status: 503 })));
	}
	concealed("No longer available");
	expect(writes).toEqual([]);
});

test("a lost write stays hidden until an exact read, even if a list still offers the operation", async () => {
	await open(notice);
	const held = Promise.withResolvers<Response>();
	detail = () => held.promise;
	await press("Decline");
	concealed("Loading…");
	const state = store.getState();
	expect(state.approvals?.open.map((card) => card.ref)).toEqual([notice.ref]);
	expect(state.approvals?.verifying?.has(notice.ref)).toBe(true);
	expect(waitingIndex(state)).toEqual([]);
	expect(waitingIndex(state, { room })).toEqual([]);
	expect(find(".waiting-chip")).toBeNull();
	await page.act(() => held.resolve(missing()));
	concealed("No longer available");
	expect(store.getState().approvals?.pending.has(`stop:${notice.ref}`)).toBe(
		true,
	);
	expect(writes).toHaveLength(1);
});

for (const outcome of ["expired", "skew", "disconnect", "denied", "mismatch"]) {
	test(`a fast local clock withdraws controls without inferring a missing receipt: ${outcome}`, async () => {
		jest.useFakeTimers();
		try {
			const card = {
				...notice,
				expiresAt: new Date(Date.now() + 5000).toISOString(),
			};
			await open(card);
			expect(selected()).toBe(card.ref);
			const original = store.getState().approvals?.byRef.get(card.ref);
			if (!original) throw new Error("Missing open operation");
			detail =
				outcome === "denied"
					? missing
					: () =>
							Response.json(
								outcome === "mismatch"
									? { ...card, generation: crypto.randomUUID() }
									: card,
							);
			const advance = (ms: number) =>
				page.act(() => {
					jest.advanceTimersByTime(ms);
				});
			await advance(5001);
			const count = () =>
				reads.filter((path) => path.endsWith(card.ref)).length;
			expect(count()).toBe(1);
			expect(waitingIndex(store.getState())).toEqual([]);
			await store.approvals.decide(original, "approve");
			await store.approvals.stop(original);
			expect(writes).toEqual([]);
			if (outcome === "denied" || outcome === "mismatch") {
				concealed("No longer available");
				await advance(60000);
				expect(count()).toBe(1);
				return;
			}
			concealed("Loading…");
			if (outcome === "disconnect") {
				await page.act(() =>
					store.dispatch({ type: "connection", status: "reconnecting" }),
				);
				await advance(60000);
				concealed("Reconnecting…");
				expect(count()).toBe(1);
				return;
			}
			if (outcome === "expired")
				detail = () => Response.json({ ...card, phase: "expired" });
			await advance(1000);
			expect(count()).toBe(2);
			if (outcome === "skew") {
				concealed("Check your device clock and reopen this card.");
				await advance(60000);
				expect(count()).toBe(2);
				detail = () => Response.json({ ...card, phase: "expired" });
				await refresh();
			}
			expect(heading()).toBe("Expired");
			expect(find("dialog .actions button")).toBeNull();
		} finally {
			jest.useRealTimers();
		}
	});
}

test("a temporarily failed receipt is not a refusal; a restored read can confirm expiry", async () => {
	await open(notice);
	list = empty;
	detail = () => new Response(null, { status: 503 });
	await closed("cancelled");
	concealed("Reconnecting…");
	detail = () => Response.json({ ...notice, phase: "expired" });
	await refresh();
	expect(heading()).toBe("Expired");
	expect(find("dialog .actions button")).toBeNull();
	expect(writes).toEqual([]);
});

test("a late reply cannot outlive a disconnect, restored login or revocation", async () => {
	await loadBuiltInMessages("zh-TW");
	await open(notice);
	const held = Promise.withResolvers<Response>();
	list = empty;
	detail = () => held.promise;
	await closed("approved");
	concealed(ZH_TW["Loading…"] ?? "missing");
	await page.act(() =>
		store.dispatch({ type: "connection", status: "reconnecting" }),
	);
	concealed(ZH_TW["Reconnecting…"] ?? "missing");
	detail = approved;
	await page.act(ready);
	expect(heading()).toBe(ZH_TW.Approved);
	detail = () => new Response(null, { status: 403 });
	await refresh();
	concealed(ZH_TW["No longer available"] ?? "missing");
	await page.act(() => held.resolve(approved()));
	concealed(ZH_TW["No longer available"] ?? "missing");
	expect(writes).toEqual([]);
});

test("a tap on an unlisted receipt waits for its own lookup, then reports real absence", async () => {
	await open(handout);
	const held = Promise.withResolvers<Response>();
	detail = () => held.promise;
	await page.act(() => openNotification(notice.ref));
	concealed("Loading…");
	await page.act(() => held.resolve(missing()));
	concealed("No longer available");
	expect(writes).toEqual([]);
});
