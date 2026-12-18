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
	APP_PROTOCOL_VERSION,
	type StandingRequestView,
	type TaskDetailView,
} from "../src/api-types.ts";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { navigate, setRouting, useRoute } from "./lib/router.ts";
import { useWorkNavigation, WorkContext } from "./lib/work-return.ts";
import TaskBoardPage from "./pages/task-board.tsx";
import { viewport } from "./workspace-fixture.tsx";

const at = "2026-10-12T01:00:00Z";
const session = {
	conversationId: "first",
	taskId: "audit",
	assignmentVersion: 1,
	agent: "scribe",
	createdAt: at,
};
const task: TaskDetailView = {
	id: session.taskId,
	version: 4,
	assignmentVersion: 1,
	assignee: "scribe",
	status: "open",
	title: "Check drafts",
	description: "One audit",
	progress: "",
	handoff: "",
	createdAt: at,
	updatedAt: at,
	history: [],
	sessions: [session],
};
const campaign = {
	...session,
	number: 1,
	closed: false,
	startedAt: at,
	title: task.title,
	preview: "",
};
const owner = (cid?: string): StandingRequestView => ({
	id: "late",
	taskId: task.id,
	agent: null,
	conversationId: cid ?? null,
	reason: null,
	suggestedSchedule: null,
	futureWork: null,
	createdAt: at,
	status: "pending",
	version: 1,
	decidedAt: null,
});
const knight: StandingRequestView = {
	...owner(),
	id: "other",
	agent: "scribe",
	conversationId: "first",
	reason: "Repeated",
	suggestedSchedule: "Friday",
	futureWork: "Check every draft",
};
const request = "Request standing task";
const retry = "Retry request";
const missing = "No matching request was found.";
const overview = "task:audit";
const thread = "campaigns:audit:first";
const root = "api/tasks/audit";
const list = `${root}/standing/requests`;
const exact = `${list}/late`;
const history = `${root}/campaign-history`;
const campaigns = { campaigns: [campaign], total: 1, matches: 1, more: false };
const listing = {
	tasks: [task],
	more: false,
	campaigns: true,
	todos: true,
	standing: true,
	rules: [{ name: "scribe", displayName: "Writer" }],
};
const posts: { path: string; body: Record<string, unknown> }[] = [];
const reads: { path: string; signal?: AbortSignal | null }[] = [];
let page: TestPage;
let restore: () => void;
let row: StandingRequestView | undefined;
let nextRead: { path: string; response: Promise<Response> } | undefined;
const button = (label: string) =>
	[...page.container.querySelectorAll("button")].find(
		(b) => b.textContent.trim() === label,
	);
const click = (label: string) => page.click(button(label) ?? null);
const refresh = () => page.act(() => tapFrame({ type: "changed" }));
const ready = (principal: string) =>
	store.dispatch({
		type: "ready",
		principal,
		name: principal,
		protocol: APP_PROTOCOL_VERSION,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
function Board() {
	const route = useRoute();
	const visit = useWorkNavigation(true, route);
	return (
		<ConfigContext.Provider
			value={{ title: "Work", timeZone: "Asia/Taipei", panes: ["rooms"] }}
		>
			<WorkContext.Provider value={visit}>
				<TaskBoardPage routeKey={route.key} />
			</WorkContext.Provider>
		</ConfigContext.Provider>
	);
}
beforeAll(async () => {
	page = await openPage();
	setRouting("/app");
	viewport(1440);
	await loadKit();
});
beforeEach(() => {
	reads.length = posts.length = 0;
	task.sessions = [session];
	row = nextRead = undefined;
	ready("owner");
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const path = new URL(String(input), "http://localhost/").pathname.slice(1);
		const json = (body: unknown) => Response.json(body);
		if (init?.method === "POST") {
			posts.push({ path, body: JSON.parse(String(init.body)) });
			if (path === `${exact}/cancel` && row) {
				row = { ...row, status: "cancelled", version: 2, decidedAt: at };
				return json(row);
			}
			throw new Error("Lost reply");
		}
		reads.push({ path, signal: init?.signal });
		if (path === nextRead?.path) {
			const { response } = nextRead;
			nextRead = undefined;
			return response;
		}
		if (path === "api/tasks") return json(listing);
		if (path === "api/tasks/status") return json({ cards: [] });
		if (path === root) return json(task);
		if (path === list) return json({ requests: row ? [row] : [], more: false });
		if (path === exact) return json(row);
		const total = task.sessions.length;
		const second = { ...campaign, conversationId: "second", number: 2 };
		if (path === history)
			return json(
				total === 1
					? campaigns
					: {
							campaigns: [campaign, second],
							total,
							matches: total,
							more: false,
						},
			);
		if (path === `${history}/second`)
			return json({ ...second, total, closing: null });
		if (path === `${history}/first`)
			return json({ ...campaign, total, closing: null });
		if (path === `${root}/sessions/first/history`)
			return json({ session, messages: [] });
		if (path === `${root}/campaigns/first/todos`)
			return json({ todos: [], total: 0, more: false });
		return json({ entries: [], more: false });
	}) as typeof fetch);
	restore = () => mock.mockRestore();
});
afterEach(async () => {
	await page.render(null);
	restore();
});
afterAll(async () => {
	setRouting(undefined);
	await page.unmount();
	await releaseDom();
});
async function boot(key = overview) {
	window.history.replaceState(
		null,
		"",
		`/app/tasks/${encodeURIComponent(key)}`,
	);
	await page.render(<Board />);
}
async function loseAndCheck() {
	await click(request);
	await click("Check decision");
	expect(page.container.textContent).toContain(missing);
	expect(button(retry)?.disabled).toBe(false);
}

for (const cid of [undefined, "first"])
	test(`${cid ?? "unbound"}: refresh finds the original, then cancel allows one fresh initiation`, async () => {
		await boot(cid ? thread : overview);
		await loseAndCheck();
		row = owner(cid);
		await refresh();
		const staleNotice = page.container.textContent.includes(missing);
		expect(posts).toHaveLength(1);
		await click("Cancel request");
		expect(posts).toHaveLength(2);
		expect(posts[1]).toEqual({ path: `${exact}/cancel`, body: { version: 1 } });
		const next = button(request) ?? button(retry);
		await page.click(next ?? null);
		expect(posts).toHaveLength(3);
		expect(posts[2]).toEqual({
			path: list,
			body: {
				requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
				...(cid && { conversationId: cid }),
			},
		});
		expect({
			staleNotice,
			action: next?.textContent.trim(),
			reused: posts[2]?.body.requestId === posts[0]?.body.requestId,
		}).toEqual({ staleNotice: false, action: request, reused: false });
	});

test("a knight or an unbound owner request cannot retire a campaign retry", async () => {
	await boot(thread);
	await loseAndCheck();
	for (row of [knight, owner()]) {
		await refresh();
		expect(page.container.textContent).toContain(missing);
	}
	row = undefined;
	await refresh();
	await click(retry);
	expect(posts).toHaveLength(2);
	expect(posts[1]).toEqual(posts[0]);
});

test("a knight appearing during retry validation blocks the POST without spending the owner key", async () => {
	await boot(thread);
	await loseAndCheck();
	row = knight;
	await click(retry);
	expect(posts).toHaveLength(1);
	expect(button("Keep as a regular task")?.disabled).toBe(false);
	row = undefined;
	await refresh();
	expect(button(retry)?.disabled).toBe(false);
	await click(retry);
	expect(posts[1]).toEqual(posts[0]);
});

function holdRead(path: string, snapshot: unknown) {
	const held = Promise.withResolvers<Response>();
	nextRead = { path, response: held.promise };
	return () => page.act(() => held.resolve(Response.json(snapshot)));
}
async function holdRefresh() {
	const release = holdRead(list, { requests: [owner()], more: false });
	await refresh();
	expect(nextRead).toBeUndefined();
	return release;
}

const raw = session.conversationId;
const transcript = `${root}/sessions/${raw}/history`;
const receipt = `${history}/${raw}`;
const admitted = { ...campaign, total: 1, closing: null };
const finished = {
	...admitted,
	closed: true,
	closing: {
		...session,
		result: "Done",
		evidence: "Notes",
		unfinished: [],
		closedAt: at,
	},
};

for (const [path, snapshot] of [
	[transcript, { session, messages: [] }],
	[receipt, admitted],
] as const)
	test(`raw link waits for ${path} and shares only the matching campaign retry`, async () => {
		const release = holdRead(path, snapshot);
		await boot(raw);
		expect(button(request)?.textContent).toBeUndefined();
		await release();
		await loseAndCheck();
		expect(posts[0]?.body).toMatchObject({ conversationId: raw });
		await page.act(() => navigate("tasks", overview));
		expect(button(retry)?.textContent).toBeUndefined();
		await page.act(() => navigate("tasks", thread));
		await click(retry);
		expect(posts[1]).toEqual(posts[0]);
	});

for (const [kind, result, status] of [
	["prepared or legacy", {}, 404],
	["unavailable", {}, 503],
	["wrong conversation", { ...admitted, conversationId: "other" }, 200],
	["wrong assignment", { ...admitted, assignmentVersion: 2 }, 200],
	["wrong agent", { ...admitted, agent: "other" }, 200],
	["closed", finished, 200],
] as const)
	test(`raw ${kind} link never offers an unbound request or loses the readable chat`, async () => {
		nextRead = {
			path: receipt,
			response: Promise.resolve(Response.json(result, { status })),
		};
		await boot(raw);
		expect(button(request)?.textContent).toBeUndefined();
		expect(page.container.querySelector(".task-history")).toBeTruthy();
		expect(posts).toEqual([]);
	});

test("a late raw receipt cannot bind the subsequent task-level request", async () => {
	const release = holdRead(receipt, admitted);
	await boot(raw);
	expect(nextRead).toBeUndefined();
	await page.act(() => navigate("tasks", overview));
	await release();
	await click(request);
	expect(posts).toEqual([
		{ path: list, body: { requestId: expect.any(String) } },
	]);
});

for (const [step, path, value] of [
	["the exact link disappears", root, { ...task, sessions: [] }],
	["the task is reassigned", root, { ...task, assignmentVersion: 2 }],
	["the campaign closes", receipt, finished],
	["the campaign no longer matches", receipt, { ...admitted, agent: "other" }],
] as const)
	test(`raw initiation rechecks before POST when ${step}`, async () => {
		await boot(raw);
		nextRead = { path, response: Promise.resolve(Response.json(value)) };
		await click(request);
		expect(posts).toEqual([]);
	});

for (const action of [request, retry])
	test(`a closing seen during raw ${action} outranks a later stale open response`, async () => {
		await boot(raw);
		if (action === retry) await loseAndCheck();
		nextRead = {
			path: receipt,
			response: Promise.resolve(Response.json(finished)),
		};
		await click(action);
		await refresh();
		expect(posts).toHaveLength(action === retry ? 1 : 0);
		expect(button(request)?.textContent).toBeUndefined();
		expect(button(retry)?.textContent).toBeUndefined();
	});

test("the owner’s raw origin labels the campaign but never selects it for transfer", async () => {
	await boot(raw);
	await click(request);
	const cid = posts[0]?.body.conversationId;
	if (typeof cid !== "string") throw new Error("Missing owner origin");
	row = {
		...owner(cid),
		version: 2,
		review: {
			agent: "guide",
			taskVersion: task.version,
			duplicateCheck: "No match",
			document: "Check totals",
		},
	};
	await click("Check decision");
	await click("Review and confirm");
	expect(
		page.container.querySelector(".standing-choices")?.textContent,
	).toContain("Request origin");
	expect(
		page.container.querySelector<HTMLInputElement>(
			`[name=standing-source][value="${raw}"]`,
		)?.checked,
	).toBe(false);
	expect(posts).toHaveLength(1);
});

for (const [event, path, response] of [
	[
		"closing in history",
		transcript,
		() => Response.json({ session, messages: [], campaignClosed: true }),
	],
	["history revocation", transcript, () => Response.json({}, { status: 404 })],
	["campaign denial", receipt, () => Response.json({}, { status: 404 })],
	["campaign closing", receipt, () => Response.json(finished)],
] as const)
	test(`a newer ${event} invalidates delayed raw submission`, async () => {
		await boot(raw);
		const release = holdRead(root, task);
		await click(request);
		expect(nextRead).toBeUndefined();
		nextRead = { path, response: Promise.resolve(response()) };
		await refresh();
		await release();
		expect(posts).toEqual([]);
	});

async function refreshBeforeCommit(
	key: string,
	action: string,
	heldPath: string,
	path: string,
	update: Response,
) {
	await boot(key);
	if (action === retry) await loseAndCheck();
	const old = Promise.withResolvers<Response>();
	nextRead = { path: heldPath, response: old.promise };
	await click(action);
	expect(nextRead).toBeUndefined();
	const signal = reads.findLast((r) => r.path === heldPath)?.signal;
	expect(signal).toBeDefined();
	const fresh = Promise.withResolvers<Response>();
	nextRead = { path, response: fresh.promise };
	await refresh();
	expect(nextRead).toBeUndefined();
	let checkedCampaign = false;
	await page.act(async () => {
		// Drain the refresh's microtasks but hold the React commit until
		// after both responses. An older GET cannot revive a lost capability.
		fresh.resolve(update);
		await new Promise<void>((done) => setTimeout(done, 0));
		expect(update.bodyUsed).toBe(true);
		reads.length = 0;
		old.resolve(Response.json(heldPath === root ? task : admitted));
		await new Promise<void>((done) => setTimeout(done, 0));
		// Exclude an independent refresh after the submission settles.
		checkedCampaign = reads.some(
			(r) => r.path === receipt && r.signal === signal,
		);
	});
	return checkedCampaign;
}

for (const key of [raw, thread, overview])
	for (const action of [request, retry])
		for (const held of key === overview ? [root] : [root, receipt])
			for (const loss of ["none", "standing", "campaigns"])
				for (const listed of [true, false])
					test(`${key} ${action} during ${held}: support lost=${loss}, listed=${listed}`, async () => {
						const update = Response.json({
							...listing,
							...(!listed && { tasks: [], more: true, cursor: "next" }),
							...(loss !== "none" && { [loss]: undefined }),
						});
						const checked = await refreshBeforeCommit(
							key,
							action,
							held,
							"api/tasks",
							update,
						);
						const allowed =
							loss === "none" || (key === overview && loss === "campaigns");
						expect({
							checked,
							sent: posts.length - Number(action === retry),
						}).toEqual({
							checked: allowed && held === root && key !== overview,
							sent: Number(allowed),
						});
					});

const reassigned = {
	...task,
	version: 5,
	assignmentVersion: 2,
	assignee: "other",
};
for (const key of [raw, thread]) {
	for (const action of [request, retry]) {
		for (const [event, path, body, status] of [
			["closing", receipt, finished, 200],
			["denial", receipt, {}, 404],
			["unavailable campaign", receipt, {}, 503],
			["invalid receipt", receipt, { ...admitted, number: -1 }, 200],
			["unavailable history", transcript, {}, 503],
			["unavailable task", root, {}, 503],
			["unavailable inbox", list, {}, 503],
			["unavailable listing", "api/tasks", {}, 503],
			["reassignment", root, reassigned, 200],
			["removed link", root, { ...task, sessions: [] }, 200],
			[
				"newer listing",
				"api/tasks",
				{ ...listing, tasks: [reassigned], rules: [] },
				200,
			],
		] as const)
			test(`${key} ${action}: ${event} invalidates the final admission before React commits`, async () => {
				await refreshBeforeCommit(
					key,
					action,
					receipt,
					path,
					Response.json(body, { status }),
				);
				expect(posts).toHaveLength(action === retry ? 1 : 0);
			});

		test(`${key} ${action}: finding a sibling request keeps this origin in flight`, async () => {
			task.sessions = [session, { ...session, conversationId: "second" }];
			await boot(key);
			if (action === retry) await loseAndCheck();
			const release = holdRead(root, task);
			await click(action);
			expect(nextRead).toBeUndefined();
			row = owner("second");
			await refresh();
			await release();
			expect(posts).toHaveLength(action === retry ? 2 : 1);
			expect(posts[0]?.body.conversationId).toBe(raw);
			if (action === retry) expect(posts[1]).toEqual(posts[0]);
		});
	}
	test(`${key}: a closing from the retry list outlives stale open receipts`, async () => {
		await boot(key);
		await loseAndCheck();
		nextRead = {
			path: history,
			response: Promise.resolve(
				Response.json({
					...campaigns,
					campaigns: [{ ...campaign, closed: true }],
				}),
			),
		};
		await click(retry);
		expect(nextRead).toBeUndefined();
		await refresh();
		expect(posts).toHaveLength(1);
		expect(button(retry)?.textContent).toBeUndefined();
		expect(button(request)?.textContent).toBeUndefined();
	});
}

for (const [decision, pending] of [
	["cancel", owner()],
	["cancel", owner("second")],
	["refuse", { ...knight, id: "late", conversationId: "second" }],
] as const)
	test(`a late raw admission cannot interrupt ${decision} for ${pending.conversationId ?? "the task"}`, async () => {
		task.sessions = [session, { ...session, conversationId: "second" }];
		row = pending;
		const releaseProbe = holdRead(receipt, { ...admitted, total: 2 });
		await boot(raw);
		const releaseTask = holdRead(root, task);
		await click(
			decision === "cancel" ? "Cancel request" : "Keep as a regular task",
		);
		expect(nextRead).toBeUndefined();
		await releaseProbe();
		await releaseTask();
		expect(posts).toEqual([
			{ path: `${exact}/${decision}`, body: { version: 1 } },
		]);
	});

const empty = { requests: [], more: false };
test("a late raw admission leaves a manual check for the task-level request alone", async () => {
	await boot();
	await click(request);
	const releaseProbe = holdRead(receipt, admitted);
	await page.act(() => navigate("tasks", raw));
	const releaseCheck = holdRead(list, empty);
	await click("Check decision");
	expect(nextRead).toBeUndefined();
	await releaseProbe();
	await releaseCheck();
	expect(button("Check decision")?.textContent).toBeUndefined();
	await page.act(() => navigate("tasks", overview));
	expect(button(retry)?.disabled).toBe(false);
	expect(posts).toHaveLength(1);
});

for (const [step, path, snapshot] of [
	["task", root, task],
	["inbox", list, empty],
	["campaigns", history, campaigns],
] as const) {
	for (const late of [owner(), owner("first"), knight]) {
		if (path === history && !late.conversationId) continue;
		const origin = late.conversationId ?? "unbound";
		test(`${origin}: a refresh finding ${late.agent ?? "owner"} during the retry’s ${step} read blocks the stale POST`, async () => {
			await boot(late.conversationId ? thread : overview);
			await loseAndCheck();
			const release = holdRead(path, snapshot);
			await click(retry);
			expect(nextRead).toBeUndefined();
			row = late;
			await refresh();
			const action = late.agent ? "Keep as a regular task" : "Cancel request";
			expect(button(action)).toBeDefined();
			await release();
			expect(posts).toHaveLength(1);
			expect(button(action)?.disabled).toBe(false);
			if (late.agent) {
				row = undefined;
				await refresh();
				await click(retry);
				expect(posts[1]).toEqual(posts[0]);
			} else {
				await click(action);
				expect(button(request)?.disabled).toBe(false);
			}
		});
	}
}

test("a pending request for another origin leaves an explicit retry in flight", async () => {
	await boot();
	await loseAndCheck();
	const release = holdRead(list, empty);
	await click(retry);
	expect(nextRead).toBeUndefined();
	row = owner("first");
	await refresh();
	expect(button("Cancel request")).toBeDefined();
	await release();
	expect(posts).toHaveLength(2);
	expect(posts[1]).toEqual(posts[0]);
});

test("an inbox read that predates the latest manual check cannot consume the renewed retry", async () => {
	await boot();
	await loseAndCheck();
	await click(retry);
	const release = await holdRefresh();
	await click("Check decision");
	await release();
	expect(page.container.textContent).toContain(missing);
	await click(retry);
	expect(posts).toHaveLength(3);
	expect(posts[2]).toEqual(posts[0]);
});

test("a previous login’s late read cannot consume the new owner’s recovery", async () => {
	await boot();
	await loseAndCheck();
	const release = await holdRefresh();
	await page.act(() => ready("another"));
	await loseAndCheck();
	await release();
	expect(page.container.textContent).toContain(missing);
	await click(retry);
	expect(posts).toHaveLength(3);
	expect(posts[1]).not.toEqual(posts[0]);
	expect(posts[2]).toEqual(posts[1]);
});

test("retiring the overview retry leaves a different campaign’s UUID intact", async () => {
	await boot(thread);
	await loseAndCheck();
	await page.act(() => navigate("tasks", overview));
	await loseAndCheck();
	row = owner();
	await refresh();
	await click("Cancel request");
	await page.act(() => navigate("tasks", thread));
	await click(retry);
	expect(posts).toHaveLength(4);
	expect(posts[3]).toEqual(posts[0]);
});
