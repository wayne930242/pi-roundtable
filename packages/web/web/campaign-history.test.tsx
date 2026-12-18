import { afterEach, expect, spyOn, test } from "bun:test";
import { APP_PROTOCOL_VERSION, type TaskDetailView } from "../src/api-types.ts";
import { App } from "./app.tsx";
import {
	base,
	campaignRead,
	closedHead,
	closedLatest,
	closingRefresh,
	config,
	confirmed,
	first,
	json,
	last,
	latest,
	next,
	old,
	page,
	report,
	rooms,
	root,
	row,
	running,
	session,
	standingPath,
} from "./campaign-history-fixture.ts";
import { store } from "./lib/app-store.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { hrefFor, navigate } from "./lib/router.ts";
import { viewport } from "./workspace-fixture.tsx";

const get = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
const button = (name: string) =>
	[...page.container.querySelectorAll("button")].find(
		(b) =>
			b.getAttribute("aria-label") === name || b.textContent.trim() === name,
	);
const click = (name: string) => page.click(button(name) ?? null);
const type = async (selector: string, value: string) => {
	const el = get(selector);
	if (!el) throw new Error(`Missing ${selector}`);
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(el),
			"value",
		)?.set?.call(el, value);
		el.dispatchEvent(new Event("input", { bubbles: true }));
	});
};
const composer = ".campaign-thread textarea";
const search = ".campaign-search input";
let restore: () => void;
let task: TaskDetailView;
let read: (
	path: string,
	query: URLSearchParams,
) => Response | Promise<Response> | undefined;
let send: () => Response | Promise<Response>;
const posts: { path: string; body: Record<string, unknown> }[] = [];
const reads: string[] = [];
afterEach(async () => {
	await page.render(null);
	restore();
	store.dispatch({ type: "rooms_loaded", rooms: [] });
});

async function boot(
	width = 1440,
	key = "task:entry",
	campaigns = true,
	initial = base,
) {
	viewport(width);
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal: "owner",
		name: "Owner",
		uploads: { perMessage: 3, maxBytes: 100 },
	});
	window.history.replaceState(
		null,
		"",
		`/app/tasks/${encodeURIComponent(key)}`,
	);
	task = initial;
	reads.length = posts.length = 0;
	read = () => undefined;
	send = () => json({ session: old, version: 4, status: "answered" });
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const raw = String(input);
		const url = new URL(raw, "http://localhost/");
		const path = url.pathname.slice(1);
		const query = url.searchParams;
		if (path === "api/config") return json(config);
		if (path === "api/rooms") return json(rooms);
		if (path === "api/workspace") return json({ roots: [] });
		if (new Headers(init?.headers).get("x-task-principal") !== "owner")
			return json({}, 403);
		if (init?.method === "POST") {
			posts.push({ path, body: JSON.parse(String(init.body)) });
			return send();
		}
		reads.push(raw);
		return read(path, query) ?? campaignRead(path, query, task, campaigns);
	}) as typeof fetch);
	restore = () => mock.mockRestore();
	await page.render(<App />);
	await page.act(() => Bun.sleep(20));
}

function noOrdinarySend() {
	expect(
		get(".task-detail textarea")?.getAttribute("aria-label"),
	).toBeUndefined();
	expect(button("Wake and send")?.textContent).toBeUndefined();
}

test("a status card's raw conversation URL requires an explicit choice even when a newer campaign exists", async () => {
	await boot(390, old.conversationId);
	expect(get(".task-content")?.textContent).toContain("Thread old");
	noOrdinarySend();
	expect(button("Do it again · New campaign")).toBeDefined();
	await click("Follow up in campaign 1");
	await type(".campaign-footer textarea", "  Which table?  ");
	await click("Do it again · New campaign");
	expect((get(".campaign-footer textarea") as HTMLTextAreaElement).value).toBe(
		"",
	);
	await page.act(() => navigate("tasks", "campaigns:entry:old"));
	await click("Follow up in campaign 1");
	expect((get(composer) as HTMLTextAreaElement).value).toBe("  Which table?  ");
	await page.act(() => navigate("tasks", old.conversationId));
	expect(posts).toEqual([]);
	await click("Send");
	expect(posts).toMatchObject([
		{ path: `${root}/old/followup`, body: { text: "  Which table?  " } },
	]);
});

test("the task row and its default conversation never send ordinary speech to a closed outing", async () => {
	await boot(1440, "task:entry", true, {
		...base,
		sessions: [session("unused"), old],
	});
	expect(get(".task-content")?.textContent).toContain("Thread old");
	await page.click(get(".work-index .task-row"));
	expect(window.location.pathname).toBe("/app/tasks/old");
	noOrdinarySend();
	await click("Do it again · New campaign");
	await type(".campaign-footer textarea", "Recalculate");
	send = () => {
		task = { ...task, version: 5, sessions: [...task.sessions, next] };
		return json({ session: next, version: 5, status: "answered" });
	};
	await click("Send");
	expect(posts).toMatchObject([
		{ path: `${root}/old/again`, body: { text: "Recalculate" } },
	]);
	expect(get(".task-content")?.textContent).toContain("Thread next");
});

test("a numbered receipt outranks a lagging history read when the board opens the same link", async () => {
	await boot(1440, "campaigns:entry:latest");
	const lag = Promise.withResolvers<Response>();
	read = (path) => {
		if (path === "api/tasks/entry/sessions/latest/history") return lag.promise;
		if (path === `${root}/latest`) return json(closedLatest);
	};
	await page.act(() => tapFrame({ type: "changed" }));
	expect(get(".campaign-thread")?.textContent).toContain(report.evidence);
	await page.act(() => lag.resolve(json({ session: latest, messages: [] })));
	await page.click(get(".work-index .task-row"));
	expect(window.location.pathname).toBe("/app/tasks/latest");
	noOrdinarySend();
	expect(button("Follow up in campaign 2")).toBeDefined();
});

test("a revoked exact check cannot reveal New conversation", async () => {
	await boot(1440, "old", true, { ...base, work: undefined });
	expect(button("Follow up in campaign 1")).toBeDefined();
	read = (path) => (path === `${root}/old` ? json({}, 404) : undefined);
	await page.act(() => tapFrame({ type: "changed" }));
	expect(button("New conversation")?.textContent).toBeUndefined();
});

for (const manual of [true, false])
	test(`a pending exact history hides first actions (manual: ${manual})`, async () => {
		const work = manual ? {} : undefined;
		const standing = manual || undefined;
		await boot(390, "latest", true, { ...base, standing, work });
		const label = manual ? "Start" : "New conversation";
		expect(button(label)).toBeDefined();
		const pending = Promise.withResolvers<Response>();
		read = (path) =>
			path.endsWith("/old/history") ? pending.promise : undefined;
		await page.act(() => navigate("tasks", "old"));
		expect(button(label)?.textContent).toBeUndefined();
		await page.act(() => pending.resolve(json({}, 404)));
		expect(button(label)?.textContent).toBeUndefined();
	});

for (const key of ["campaigns:entry", "campaigns:entry:old", "old"])
	test(`one-time standing approval only offers follow-up on ${key}`, async () => {
		await boot(1440, "latest", true, { ...base, standing: true });
		read = (path) => (path === standingPath ? confirmed(2) : undefined);
		await page.act(() => navigate("tasks", key));
		if (key === "campaigns:entry") {
			await click("Load more campaigns");
			await click("Campaign 1");
			expect(
				button("Run again with current data")?.textContent,
			).toBeUndefined();
			expect(get(".campaign-hint")?.textContent).not.toContain("A new run");
			await click("Ask about this campaign");
		} else await click("Follow up in campaign 1");
		expect(button("Do it again · New campaign")?.textContent).toBeUndefined();
		expect(get(".campaign-hint")?.textContent).not.toContain("A new run");
		await type(".campaign-footer textarea", "Which table?");
		await click("Send");
		expect(posts.map((p) => p.path)).toEqual([`${root}/old/followup`]);
	});

test("a pending standing read cannot restore a saved repeat mode", async () => {
	await boot(390, "old", true, { ...base, standing: true });
	await click("Do it again · New campaign");
	const pending = Promise.withResolvers<Response>();
	read = (path) => (path === standingPath ? pending.promise : undefined);
	await page.act(() => navigate("tasks", "campaigns:entry:old"));
	noOrdinarySend();
	expect(button("Follow up in campaign 1")).toBeDefined();
	await page.act(() => pending.resolve(confirmed(1)));
	expect(get(composer)).toBeTruthy();
});

test("a closed scheduled link takes priority over an unused manual opening", async () => {
	await boot(390, "old", true, {
		...base,
		standing: true,
		nextRun: null,
		work: {},
	});
	expect(button("Start")?.textContent).toBeUndefined();
	expect(button("Follow up in campaign 1")).toBeDefined();
	expect(button("Do it again · New campaign")).toBeDefined();
	expect(posts).toEqual([]);
});

test("Stop still names the running request while a closed history waits for its tail", async () => {
	await boot(1440, "campaigns:entry:latest");
	const sending = Promise.withResolvers<Response>();
	const tail = Promise.withResolvers<Response>();
	send = () => sending.promise;
	await type(".task-detail textarea", "Check totals");
	await click("Wake and send");
	const requestId = posts[0]?.body.requestId;
	expect(requestId).toBeString();
	read = closingRefresh(tail.promise);
	try {
		await page.act(() => tapFrame({ type: "changed" }));
		expect(reads.some((path) => path.includes("after=tail"))).toBeTrue();
		expect(page.container.textContent).not.toContain("Partial history");
		expect(get(".campaign-mode")).toBeNull();
		noOrdinarySend();
		send = () => json({ stopped: true });
		await click("Stop");
		expect(posts[1]).toMatchObject({
			path: "api/tasks/entry/sessions/latest/stop",
			body: { requestId },
		});
	} finally {
		await page.act(() => tail.resolve(json({ session: latest, messages: [] })));
		await page.act(() => sending.resolve(json({}, 409)));
	}
});

for (const key of ["old", "campaigns:entry:old"])
	test(`Stop begun on a pending follow-up never stops its successor on ${key}`, async () => {
		await boot(1440, key);
		await click("Follow up in campaign 1");
		await type(".campaign-footer textarea", "ask A");
		const pending = Promise.withResolvers<Response>();
		send = () => pending.promise;
		await click("Send");
		expect(posts[0]?.path).toBe(`${root}/old/followup`);
		const stop = button("Stop");
		if (!stop) throw new Error("Missing Stop");
		await page.act(() => {
			stop.focus();
			stop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		});
		const successor = crypto.randomUUID();
		read = (path) =>
			path === "api/tasks/status"
				? json({ cards: [running(successor)] })
				: undefined;
		await page.act(() => tapFrame({ type: "task_status_changed" }));
		await page.act(() =>
			pending.resolve(json({ session: old, version: 4, status: "answered" })),
		);
		send = () => json({ stopped: true });
		await page.click(stop);
		expect(posts).toHaveLength(1);
		await click("Stop");
		expect(posts[1]).toMatchObject({
			path: "api/tasks/entry/sessions/old/stop",
			body: { requestId: successor },
		});
	});

test("a delayed or denied direct closing check never falls back to a generic composer", async () => {
	await boot(390, "latest");
	expect(button("Wake and send")).toBeDefined();
	const pending = Promise.withResolvers<Response>();
	read = (path) => (path === `${root}/old` ? pending.promise : undefined);
	await page.act(() => navigate("tasks", old.conversationId));
	noOrdinarySend();
	await page.act(() => pending.resolve(json({}, 404)));
	noOrdinarySend();
	expect(get(".campaign-mode")?.textContent).toBeUndefined();
	expect(posts).toEqual([]);
});

test("closing while composing preserves unclassified text without choosing or dispatching a mode", async () => {
	await boot(390, "latest");
	await type(".task-detail textarea", "Check the total");
	read = (path) => {
		if (path === "api/tasks/entry/sessions/latest/history")
			return json({ session: latest, messages: [], campaignClosed: true });
		if (path === `${root}/latest`) return json(closedLatest);
	};
	await page.act(() => tapFrame({ type: "changed" }));
	noOrdinarySend();
	expect(button("Start knight")?.textContent).toBeUndefined();
	expect(page.container.textContent).toContain("Check the total");
	await click("Follow up in campaign 2");
	await click("Restore draft");
	expect((get(".campaign-footer textarea") as HTMLTextAreaElement).value).toBe(
		"Check the total",
	);
	await click("Do it again · New campaign");
	expect((get(".campaign-footer textarea") as HTMLTextAreaElement).value).toBe(
		"",
	);
	expect(posts).toEqual([]);
});

for (const key of ["latest", "campaigns:entry:latest"])
	test(`a closed first page retires ordinary speech before the history tail on ${key}`, async () => {
		await boot(1440, key);
		await type(".task-detail textarea", "Unclassified question");
		const stale = button("Wake and send");
		if (!stale) throw new Error("Missing ordinary send");
		const head = Promise.withResolvers<Response>();
		const tail = Promise.withResolvers<Response>();
		let closed = false;
		read = (path, query) => {
			if (path.endsWith("/latest/history"))
				return query.has("after") ? tail.promise : head.promise;
			if (closed && path === `${root}/latest`) return json(closedLatest);
		};
		await page.act(() => tapFrame({ type: "changed" }));
		closed = true;
		await page.act(() => head.resolve(json(closedHead)));
		try {
			expect(reads.some((path) => path.includes("after=tail"))).toBeTrue();
			expect(page.container.textContent).not.toContain("Partial history");
			send = () => json({}, 409);
			await page.click(stale);
			expect(posts).toEqual([]);
			noOrdinarySend();
			expect(button("Follow up in campaign 2")?.textContent).toBeUndefined();
		} finally {
			await page.act(() =>
				tail.resolve(
					json({ session: latest, messages: [], campaignClosed: true }),
				),
			);
		}
		read = (path) => {
			if (path.endsWith("/latest/history"))
				return json({ session: latest, messages: [], campaignClosed: true });
			if (path === `${root}/latest`) return json(closedLatest);
		};
		await page.act(() => tapFrame({ type: "changed" }));
		noOrdinarySend();
		await click("Follow up in campaign 2");
		await click("Restore draft");
		expect(
			(get(".campaign-footer textarea") as HTMLTextAreaElement).value,
		).toBe("Unclassified question");
		expect(posts).toEqual([]);
	});

test("a closing on a later history page wins over a delayed campaign record on either route", async () => {
	await boot(390, "campaigns:entry:latest");
	expect(button("Wake and send")).toBeDefined();
	read = (path, query) => {
		if (path === "api/tasks/entry/sessions/latest/history")
			return json({
				session: latest,
				messages: [],
				...(query.has("after") ? { campaignClosed: true } : { next: "tail" }),
			});
	};
	await page.act(() => tapFrame({ type: "changed" }));
	noOrdinarySend();
	await page.act(() => navigate("tasks", "latest"));
	noOrdinarySend();
	expect(get(".campaign-mode")).toBeNull();
	expect(posts).toEqual([]);
});

test("a rejected stale send stays unclassified and cannot overwrite an existing campaign draft", async () => {
	await boot(390, "latest");
	await type(".task-detail textarea", "Before closing");
	send = () => {
		read = (path) => {
			if (path === "api/tasks/entry/sessions/latest/history")
				return json({ session: latest, messages: [], campaignClosed: true });
			if (path === `${root}/latest`) return json(closedLatest);
		};
		return json({}, 409);
	};
	await click("Wake and send");
	noOrdinarySend();
	await click("Follow up in campaign 2");
	await type(".campaign-footer textarea", "Different question");
	expect(button("Restore draft")).toBeUndefined();
	await click("Do it again · New campaign");
	await click("Restore draft");
	expect((get(".campaign-footer textarea") as HTMLTextAreaElement).value).toBe(
		"Before closing",
	);
	await click("Follow up in campaign 2");
	expect((get(".campaign-footer textarea") as HTMLTextAreaElement).value).toBe(
		"Different question",
	);
	expect(posts).toHaveLength(1);
});

test("desktop: search, include closings, reset cursors and inspect an off-page closing without dispatch", async () => {
	await boot();
	expect(get(".task-content")?.textContent).toContain("Thread latest");
	expect(button("Campaigns")).toBeDefined();
	await click("Campaigns");
	expect(get(".campaign-list")?.textContent).toContain("Fresh numbers");
	await click("Load more campaigns");
	expect(
		reads.some(
			(path) =>
				new URL(path, "http://localhost/").searchParams.get("cursor") ===
				first.cursor,
		),
	).toBe(true);
	await click("Campaign 1");
	expect(get(".campaign-list")?.textContent).toContain(report.evidence);
	expect(get(".campaign-list")?.textContent).toContain(report.unfinished[0]);
	await type(search, "Appendix & 3");
	expect(get(".campaign-list")?.textContent).not.toContain(report.evidence);
	await click("Include closing records");
	const query = new URL(
		reads.filter((path) => path.startsWith(`${root}?`)).at(-1) ?? "",
		"http://localhost/",
	).searchParams;
	expect(query.get("includeClosings")).toBe("1");
	expect(query.get("query")).toBe("Appendix & 3");
	expect(query.has("cursor")).toBe(false);
	await click("Campaign 1");
	await click("Ask about this campaign");
	expect(get(".campaign-thread")?.textContent).toContain("Thread old");
	expect(get(".campaign-thread")?.textContent).not.toContain("Thread latest");
	expect(posts).toEqual([]);
	await type(composer, "Which table?");
	await click("Send");
	expect(posts).toEqual([
		{
			path: `${root}/old/followup`,
			body: {
				assignmentVersion: 1,
				version: 4,
				requestId: expect.any(String),
				text: "Which table?",
			},
		},
	]);
	expect(get(".campaign-thread")?.textContent).toContain(report.result);
});

test("phone: explicit choice, separate drafts, one repeat despite double submit and an exact destination", async () => {
	await boot(390, "campaigns:entry:old");
	expect(get(".campaign-thread")?.textContent).toContain(report.evidence);
	expect(get(".task-index")).toBeNull();
	expect(get(".task-workspace[data-work-swipe]")).toBeTruthy();
	await click("Follow up in campaign 1");
	await type(composer, "Where from?");
	await click("Do it again · New campaign");
	expect((get(composer) as HTMLTextAreaElement).value).toBe("");
	await type(composer, "Use the new data");
	await click("Follow up in campaign 1");
	expect((get(composer) as HTMLTextAreaElement).value).toBe("Where from?");
	await click("Do it again · New campaign");
	expect(posts).toEqual([]);
	const pending = Promise.withResolvers<Response>();
	send = () => pending.promise;
	await page.act(() => {
		button("Send")?.click();
		button("Send")?.click();
	});
	expect(posts).toEqual([
		{
			path: `${root}/old/again`,
			body: {
				assignmentVersion: 1,
				version: 4,
				requestId: expect.any(String),
				text: "Use the new data",
			},
		},
	]);
	task = { ...base, version: 5, sessions: [...base.sessions, next] };
	await page.act(() =>
		pending.resolve(json({ session: next, version: 5, status: "answered" })),
	);
	expect(get(".campaign-thread")?.textContent).toContain("Thread next");
	expect(posts).toHaveLength(1);
});

test("stale replies and a revoked exact lookup cannot restore closing content or send controls", async () => {
	await boot(1024, "campaigns:entry");
	expect(get(search)).toBeTruthy();
	const delayed = Promise.withResolvers<Response>();
	read = (path, query) =>
		path === root && query.get("query") === "a" ? delayed.promise : undefined;
	await type(search, "a");
	await type(search, "b");
	await page.act(() => delayed.resolve(json(last)));
	expect(button("Campaign 1")).toBeUndefined();
	await page.act(() => navigate("tasks", "campaigns:entry:old"));
	expect(get(".campaign-thread")?.textContent).toContain(report.evidence);
	read = (path) => (path === `${root}/old` ? json({}, 404) : undefined);
	await page.act(() => tapFrame({ type: "changed" }));
	expect(page.container.textContent).not.toContain(report.evidence);
	expect(get(composer)).toBeNull();
	expect(posts).toEqual([]);
});

test("Files returns to the precise off-page campaign and draft, not the newest session", async () => {
	await boot(390, "campaigns:entry");
	await click("Load more campaigns");
	await click("Campaign 1");
	await click("Follow up in campaign 1");
	await type(composer, "What did you check?");
	await page.act(() => navigate("workspace"));
	await page.act(() => Bun.sleep(20));
	const back = get(".topbar .work-back");
	expect(back?.getAttribute("href")).toBe(
		hrefFor("tasks", "campaigns:entry:old"),
	);
	read = (path) =>
		path === "api/tasks"
			? json({
					tasks: [],
					rules: [{ name: "scribe", displayName: "Scribe" }],
					more: true,
					cursor: "different",
					campaigns: true,
				})
			: undefined;
	await page.click(back);
	expect((get(composer) as HTMLTextAreaElement).value).toBe(
		"What did you check?",
	);
	expect(get(".campaign-thread")?.textContent).toContain("Thread old");
	await click("Back to campaigns");
	expect(button("Campaign 1")).toBeDefined();
	expect(posts).toEqual([]);
});

test("ambiguous retries keep the request key and a late success never redirects another selection", async () => {
	await boot(1023, "campaigns:entry:old");
	await click("Do it again · New campaign");
	await type(composer, "new run");
	send = () => json({}, 500);
	await click("Send");
	const delayed = Promise.withResolvers<Response>();
	send = () => delayed.promise;
	await click("Send");
	expect(posts).toHaveLength(2);
	expect(posts[1]).toEqual(posts[0]);
	await page.act(() => navigate("tasks", "campaigns:entry:latest"));
	task = { ...base, version: 5, sessions: [...base.sessions, next] };
	await page.act(() =>
		delayed.resolve(json({ session: next, version: 5, status: "answered" })),
	);
	expect(get(".campaign-thread")?.textContent).toContain("Thread latest");
});

test("a previous assignment stays readable without send controls and missing keys never open the latest", async () => {
	await boot(390, "campaigns:entry:old");
	task = { ...base, assignmentVersion: 4 };
	await page.act(() => tapFrame({ type: "changed" }));
	expect(get(".campaign-thread")?.textContent).toContain(report.result);
	expect(get(".campaign-mode")).toBeNull();
	expect(get(composer)).toBeNull();
	await page.act(() => navigate("tasks", "campaigns:entry:missing"));
	expect(page.container.textContent).not.toContain("Thread latest");
	expect(get(composer)).toBeNull();
	expect(posts).toEqual([]);
});

test("a scheduled draft without a manual opening still offers campaign history", async () => {
	await boot(390);
	task = { ...base, work: {}, sessions: [old] };
	read = (path) =>
		path === root
			? json({ ...last, total: 1, matches: 1 })
			: path === `${root}/old`
				? json({ ...row(old, 1), total: 1, closing: report })
				: undefined;
	await page.act(() => tapFrame({ type: "changed" }));
	await click("Campaigns");
	await click("Campaign 1");
	expect(get(".campaign-thread")?.textContent).toContain(report.evidence);
	expect(posts).toEqual([]);
});

for (const trigger of ["pointer", "Space", "switch mode", "draft", "number"])
	test(`a ${trigger} gesture cannot confirm a replacement campaign, revision or draft`, async () => {
		await boot(390, "campaigns:entry:old");
		await click("Do it again · New campaign");
		await type(composer, "new run");
		if (trigger === "switch mode") {
			await click("Follow up in campaign 1");
			await type(composer, "why?");
		}
		const start = button("Send");
		if (!start) throw new Error("missing submit");
		await page.act(() => {
			start.focus();
			start.dispatchEvent(
				trigger === "Space"
					? new KeyboardEvent("keydown", { key: " ", bubbles: true })
					: new PointerEvent("pointerdown", { bubbles: true }),
			);
		});
		if (trigger === "switch mode") await click("Do it again · New campaign");
		else if (trigger === "draft") await type(composer, "revised");
		else {
			task = {
				...base,
				version: trigger === "number" ? 4 : 5,
				sessions:
					trigger === "number" ? [...base.sessions, next] : base.sessions,
			};
			await page.act(() => tapFrame({ type: "changed" }));
		}
		await page.act(() => {
			start.dispatchEvent(
				new KeyboardEvent("keyup", { key: " ", bubbles: true }),
			);
			start.click();
		});
		expect(posts).toEqual([]);
		expect((get(composer) as HTMLTextAreaElement).value).toBe(
			trigger === "draft" ? "revised" : "new run",
		);
	});

test("at 390px the selected action stays visible after leaving the button to type", async () => {
	await boot(390, "campaigns:entry:old");
	const initial = document.body.style.cssText;
	try {
		document.body.style.cssText =
			"--text:black;--accent:red;--task-wash:yellow;--gold-wash:yellow;--accent-soft:yellow";
		await click("Do it again · New campaign");
		await type(composer, "new run");
		get(composer)?.focus();
		const style = (name: string) => {
			const button = get(`.campaign-mode [aria-pressed=${name}]`);
			if (!button) throw new Error("missing mode");
			const s = window.getComputedStyle(button);
			return [s.color, s.backgroundColor, s.borderTopColor, s.fontWeight];
		};
		expect(style("true")).not.toEqual(style("false"));
	} finally {
		document.body.style.cssText = initial;
	}
});

test("legacy task hosts retain ordinary detail without campaign probes", async () => {
	await boot(390, "latest", false);
	expect(get(".task-content")?.textContent).toContain("Thread latest");
	expect(button("Campaigns")).toBeUndefined();
	expect(reads.some((path) => path.startsWith(root))).toBe(false);
});
