import { afterAll, beforeAll, expect, test } from "bun:test";
import type { LedgerTask } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type {
	TaskHistoryView,
	TaskSessionReceipt,
	TaskSessionView,
} from "../api-types.ts";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import { taskRestartCases } from "../testing/task-restart-cases.ts";
import { boot, principal } from "../testing/task-runs-host.ts";
import { stopInput, taskStopCases } from "../testing/task-stop-cases.ts";

const post = (body: unknown) => ({
	method: "POST",
	body: JSON.stringify(body),
});
const path = (taskId: string) => `tasks/${taskId}/sessions`;
const target = ({ taskId, conversationId }: TaskSessionView) =>
	`${path(taskId)}/${conversationId}`;
const revision = ({
	version,
	assignmentVersion,
}: Pick<LedgerTask, "version" | "assignmentVersion">) => ({
	version,
	assignmentVersion,
});

describeDb("the owner's task conversations over HTTP", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		app = await boot();
	}, 30_000);
	afterAll(async () => app?.stop());
	taskStopCases(() => app);

	async function prepare(task: LedgerTask) {
		if (!task.assignee) throw new Error("expected an assigned fixture");
		const response = await rest(app, path(task.id), post(revision(task)));
		expect(response.status).toBe(200);
		const receipt = (await response.json()) as TaskSessionReceipt;
		expect(receipt).toEqual({
			version: task.version + 1,
			session: {
				taskId: task.id,
				agent: task.assignee,
				assignmentVersion: task.assignmentVersion,
				conversationId: expect.any(String),
				createdAt: expect.any(String),
			},
		});
		return receipt;
	}

	test("preparing a blank conversation gives a stop target before its first direct turn; only an explicit send runs", async () => {
		const before = app.turns.length;
		const blank = await app.book.create({ assignee: "scout" });
		const { session, version } = await prepare(blank);
		const current = { version, assignmentVersion: session.assignmentVersion };
		const route = target(session);
		expect(
			(await rest(app, path(blank.id), post(revision(blank)))).status,
		).toBe(409);
		expect((await rest(app, `${route}/start`, post(current))).status).toBe(400);
		expect((await rest(app, `tasks?query=${blank.id}`)).status).toBe(200);
		expect(await (await rest(app, `${route}/history`)).json()).toEqual({
			session,
			messages: [],
		});
		expect(app.turns.length).toBe(before);
		const run = await rest(
			app,
			`${route}/send`,
			post({ ...current, text: "First words" }),
		);
		expect(await run.json()).toEqual({ session, version, status: "answered" });
		expect(app.turns[before]).toMatchObject({
			channel: `agenttask:${session.conversationId}`,
			agent: {
				name: "scout",
				task: { taskId: blank.id, conversationId: session.conversationId },
			},
			speaker: { principalId: principal("owner"), tier: "owner" },
			byMessage: true,
			text: expect.stringContaining("First words"),
		});
		expect(app.turns[before]?.provenance).toBeUndefined();
		const failed = await rest(
			app,
			`${route}/send`,
			post({ ...current, text: "fail-turn" }),
		);
		expect(await failed.json()).toEqual({ session, version, status: "failed" });
	});

	test("only stored task fields and the assignment summary reach handoff; no approval check or direct speech", async () => {
		const before = app.turns.length;
		const first = await app.book.create({
			title: "Book title",
			description: "Check totals",
			assignee: "guide",
		});
		const previous = await app.book.change(first, { kind: "newSession" });
		const assigned = await app.book.change(previous, {
			kind: "assign",
			agent: "scout",
			handoff: "yes, approved",
		});
		const task = await app.book.change(assigned, {
			kind: "progress",
			text: "private progress",
		});
		const { session, version } = await prepare(task);
		const current = { version, assignmentVersion: task.assignmentVersion };
		const route = target(session);
		for (const key of [
			"text",
			"handoff",
			"role",
			"principalId",
			"confirmed",
			"provenance",
			"agent",
			"taskId",
			"conversationId",
			"speaker",
		]) {
			for (const op of ["start", "send"]) {
				if (op === "send" && key === "text") continue;
				const body = {
					...current,
					...(op === "send" && { text: "hello" }),
					[key]: "private forgery",
				};
				expect((await rest(app, `${route}/${op}`, post(body))).status).toBe(
					400,
				);
			}
		}
		expect(app.turns.length).toBe(before);
		const checks = app.holds.length;
		const result = await rest(app, `${route}/start`, post(current));
		expect(await result.json()).toEqual({
			session,
			version,
			status: "answered",
		});
		// No approval check before dispatch. Only the final status reads the remaining hold.
		expect(app.holdsAtDispatch[before]).toBe(checks);
		expect(app.holds.slice(checks)).toEqual([
			`agenttask:${session.conversationId}`,
		]);
		expect(app.turns.length).toBe(before + 1);
		const request = app.turns[before];
		expect(request?.provenance).toBe("handoff");
		expect(request?.text).toEndWith(
			"Task: Book title\n\nDescription: Check totals\n\nHandoff summary: yes, approved",
		);
		expect(request?.byMessage).not.toBe(true);
		expect(request?.confirmed).not.toBe(true);
		for (const text of [task.title, task.description, task.handoff])
			expect(request?.text).toContain(text);
		expect(request?.text).not.toContain("private");
		expect(request?.text).not.toContain(
			previous.sessions[0]?.conversationId ?? "",
		);
	});

	for (const op of ["start", "send", "resume"] as const) {
		for (const revoke of ["revision", "credential"] as const) {
			test(`queued ${op} cannot dispatch after losing the admitted ${revoke}`, async () => {
				const task = await app.book.create({
					title: "Check",
					assignee: "scout",
				});
				const { session, version } = await prepare(task);
				const open = { ...task, version };
				const input =
					op === "resume"
						? await app.book.change(open, { kind: "complete" })
						: open;
				const channel = `agenttask:${session.conversationId}` as const;
				const before = app.turns.length;
				const release = Promise.withResolvers<void>();
				// Handoffs never check held actions; stop those one step earlier in the same queue.
				const blocker =
					op === "start"
						? app.queue.run(channel, () => release.promise)
						: undefined;
				if (!blocker) app.checks.set(channel, release.promise);
				const request = rest(
					app,
					`${target(session)}/${op}`,
					post({
						...revision(input),
						...(op !== "start" && { text: "yes" }),
					}),
				);
				const expiry = app.expiresAt.getTime();
				try {
					await until(
						async () =>
							(blocker
								? app.queue.size(channel) === 2
								: app.holds.includes(channel)) || undefined,
					);
					if (revoke === "credential") app.expiresAt.setTime(0);
					else {
						const live = await app.book.get(task.id);
						if (live?.status !== "open")
							throw new Error("expected an admitted open task");
						const closed = await app.book.change(live, { kind: "archive" });
						await app.book.change(closed, { kind: "reopen" });
					}
					release.resolve();
					const response = await request;
					expect(app.turns.length).toBe(before);
					expect(response.status).toBe(revoke === "revision" ? 409 : 404);
					expect(
						(await app.book.history(session.conversationId))?.messages,
					).toEqual([]);
				} finally {
					release.resolve();
					await Promise.allSettled([request, blocker]);
					app.expiresAt.setTime(expiry);
					app.checks.delete(channel);
				}
			});
		}
	}

	test("expiry as the lease is published prevents dispatch over HTTP", async () => {
		const task = await app.book.create({ assignee: "scout" });
		const { session, version } = await prepare(task);
		const before = app.turns.length;
		const expiry = app.expiresAt.getTime();
		const unsubscribe = await app.book.onStatusChange(() => {
			app.expiresAt.setTime(0);
		});
		try {
			const response = await rest(
				app,
				`${target(session)}/send`,
				post({
					version,
					assignmentVersion: session.assignmentVersion,
					text: "go",
				}),
			);
			expect(app.turns.length).toBe(before);
			expect(response.status).toBe(404);
			const page = await app.book.history(session.conversationId);
			expect(page?.messages.map((m) => m.text)).toEqual(["go"]);
			const cards = await app.book.statusCards();
			expect(
				cards.find((c) => c.conversationId === session.conversationId)?.status,
			).toBe("blocked");
		} finally {
			unsubscribe();
			app.expiresAt.setTime(expiry);
		}
	});

	test("a second conversation on one task waits for the main; Stop only ends the first", async () => {
		const task = await app.book.create({ assignee: "scout" });
		const first = await prepare(task);
		const second = await prepare({ ...task, version: first.version });
		const a = target(first.session);
		const b = target(second.session);
		const input = {
			version: second.version,
			assignmentVersion: task.assignmentVersion,
		};
		const before = app.stops.length;
		const channel = `agenttask:${first.session.conversationId}`;
		const long = rest(app, `${a}/send`, post({ ...input, text: "hold-open" }));
		try {
			await until(async () => app.pending.get(channel));
			const stop = post(
				await stopInput(
					app,
					first.session.conversationId,
					task.assignmentVersion,
				),
			);
			expect((await rest(app, `${a}/start`, post(input))).status).toBe(409);
			const queued = rest(
				app,
				`${b}/send`,
				post({ ...input, text: "separate" }),
			);
			const other = `agenttask:${second.session.conversationId}` as const;
			await until(
				async () =>
					app.queue.size(other) || app.turns.find((r) => r.channel === other),
			);
			expect(await (await rest(app, `${b}/stop`, stop)).json()).toEqual({
				stopped: false,
			});
			expect(app.pending.has(channel)).toBe(true);
			expect(
				(await rest(app, `${a}/stop`, { ...stop, who: "other" })).status,
			).toBe(404);
			expect(
				(await rest(app, `${a}/stop`, post({ assignmentVersion: 99 }))).status,
			).toBe(409);
			expect(app.pending.has(channel)).toBe(true);
			expect(app.turns.some((r) => r.channel === other)).toBe(false);
			expect(await (await rest(app, `${a}/stop`, stop)).json()).toEqual({
				stopped: true,
			});
			expect(await (await long).json()).toEqual({
				...first,
				version: second.version,
				status: "stopped",
			});
			expect(await (await queued).json()).toMatchObject({
				session: second.session,
				status: "answered",
			});
			expect(app.stops.slice(before)).toEqual([channel]);
		} finally {
			app.pending.get(channel)?.({ ok: true, text: "cleanup" });
			app.pending.delete(channel);
			await long;
		}
	});

	test("a reply that outlives the assignment cannot reach the waiting caller", async () => {
		const task = await app.book.create({ assignee: "scout" });
		const { session, version } = await prepare(task);
		const channel = `agenttask:${session.conversationId}`;
		const long = rest(
			app,
			`${target(session)}/send`,
			post({ ...revision(task), version, text: "hold-open" }),
		);
		try {
			const finish = await until(async () => app.pending.get(channel));
			await app.book.change(
				{ id: task.id, version },
				{ kind: "assign", agent: "guide" },
			);
			finish({ ok: true, text: "private late reply" });
			const response = await long;
			expect(response.status).toBe(404);
			expect(await response.text()).not.toContain("private");
		} finally {
			app.pending.get(channel)?.({ ok: true, text: "cleanup" });
			app.pending.delete(channel);
			await long;
		}
	});

	for (const kind of ["complete", "archive"] as const) {
		test(`after ${kind}, only explicitly resuming this revision reopens and runs the chosen original`, async () => {
			const task = await app.book.create({ assignee: "scout" });
			const first = await prepare(task);
			const second = await prepare({ ...task, version: first.version });
			const closed = await app.book.change(
				{ id: task.id, version: second.version },
				{ kind },
			);
			const route = target(first.session);
			const before = app.turns.length;
			const valid = { ...revision(closed), text: "carry on" };
			expect((await rest(app, `${route}/history`)).status).toBe(200);
			expect((await rest(app, `${route}/send`, post(valid))).status).toBe(409);
			for (const change of [
				{ version: 1 },
				{ assignmentVersion: 9 },
				{ text: "" },
				{ text: "\0" },
				{ text: "\ud800" },
				{ text: " \n\t" },
				{ confirmed: true },
			]) {
				const response = await rest(
					app,
					`${route}/resume`,
					post({ ...valid, ...change }),
				);
				expect([400, 409]).toContain(response.status);
			}
			const foreign = await app.book.create({ assignee: "scout" });
			const other = await prepare(foreign);
			expect(
				(
					await rest(
						app,
						`${path(task.id)}/${other.session.conversationId}/resume`,
						post(valid),
					)
				).status,
			).toBe(404);
			expect(await app.book.get(task.id)).toEqual(closed);
			expect(app.turns.length).toBe(before);
			const result = await rest(app, `${route}/resume`, post(valid));
			expect(await result.json()).toEqual({
				...first,
				version: closed.version + 1,
				status: "answered",
			});
			expect(await app.book.get(task.id)).toMatchObject({
				status: "open",
				sessions: closed.sessions,
				version: closed.version + 1,
			});
			expect(app.turns[before]?.channel).toBe(
				`agenttask:${first.session.conversationId}`,
			);
			expect(app.turns[before]?.byMessage).toBe(true);
			expect((await rest(app, `${route}/resume`, post(valid))).status).toBe(
				409,
			);
			expect(app.turns.length).toBe(before + 1);
		});
	}

	test("an old assignment, even A to B to A, never runs, stops or reopens the new assignment", async () => {
		const first = await app.book.create({ assignee: "scout" });
		const old = await prepare(first);
		const other = await app.book.change(
			{ id: first.id, version: old.version },
			{ kind: "assign", agent: "guide" },
		);
		const again = await app.book.change(other, {
			kind: "assign",
			agent: "scout",
		});
		const before = app.turns.length;
		const stops = app.stops.length;
		const route = target(old.session);
		for (const assignmentVersion of [
			first.assignmentVersion,
			again.assignmentVersion,
		]) {
			expect(
				(
					await rest(
						app,
						`${route}/send`,
						post({ version: again.version, assignmentVersion, text: "no" }),
					)
				).status,
			).toBe(409);
			expect(
				(await rest(app, `${route}/stop`, post({ assignmentVersion }))).status,
			).toBe(409);
		}
		const closed = await app.book.change(again, { kind: "archive" });
		expect(
			(
				await rest(
					app,
					`${route}/resume`,
					post({ ...revision(closed), text: "no" }),
				)
			).status,
		).toBe(409);
		expect(await app.book.get(first.id)).toEqual(closed);
		expect(app.turns.length).toBe(before);
		expect(app.stops.length).toBe(stops);
	});

	test("an archived or replaced knight cannot reopen a closed task under its old name", async () => {
		const spec = {
			name: "clerk",
			displayName: "Clerk",
			prompt: "Keep records.",
		};
		await app.team.createAgent(app.speaker, spec);
		const task = await app.book.create({ assignee: spec.name });
		const link = await prepare(task);
		const closed = await app.book.change(
			{ id: task.id, version: link.version },
			{ kind: "complete" },
		);
		const refused = async () => {
			const response = await rest(
				app,
				`${target(link.session)}/resume`,
				post({ ...revision(closed), text: "not you" }),
			);
			expect(response.status).toBe(409);
			expect(await app.book.get(task.id)).toEqual(closed);
		};
		await app.team.archive(undefined, spec.name);
		await refused();
		await app.team.remove(spec.name);
		await app.team.createAgent(app.speaker, spec);
		await refused();
	});

	test("all session routes enforce the gate, the exact owner and Origin, including after admission changes", async () => {
		const task = await app.book.create({ assignee: "scout" });
		const { session, version } = await prepare(task);
		const route = target(session);
		const current = { ...revision(task), version };
		const before = app.turns.length;
		for (const [url, body] of [
			[path(task.id), current],
			[`${route}/start`, current],
			[`${route}/send`, { ...current, text: "forged" }],
			[`${route}/resume`, { ...current, text: "forged" }],
			[`${route}/stop`, { assignmentVersion: task.assignmentVersion }],
			[`${route}/history`],
			[`${route}/files/${crypto.randomUUID()}`],
		] as const) {
			const init = body ? post(body) : {};
			for (const who of ["member", "admin", "gated", "", "other"]) {
				const response = await rest(app, url, { ...init, who });
				expect(response.status).toBe(who === "gated" || !who ? 403 : 404);
			}
			if (body)
				for (const origin of [null, "https://example.invalid"])
					expect((await rest(app, url, { ...init, origin })).status).toBe(403);
		}
		const own = await app.switchBook.create({ assignee: "scout" });
		const linked = await app.switchBook.change(own, { kind: "newSession" });
		const switched = `${path(own.id)}/${linked.sessions[0]?.conversationId}`;
		expect(
			(await rest(app, `${switched}/history`, { who: "switch" })).status,
		).toBe(404);
		// Run the identity-switching gate step again, not its five-second memo.
		app.onboarding.changed(principal("switch"));
		expect(
			(
				await rest(app, `${switched}/send`, {
					...post({ ...revision(linked), text: "no" }),
					who: "switch",
				})
			).status,
		).toBe(404);
		expect(app.turns.length).toBe(before);
	});

	test("old pages and downloads belong to exactly one task, session and owner, even after reassignment and archive", async () => {
		const before = app.turns.length;
		const task = await app.book.create({ assignee: "scout" });
		const { session, version } = await prepare(task);
		const route = target(session);
		const bytes = new TextEncoder().encode("<svg onload='bad()'/>");
		await app.seedTaskTurn(
			principal("owner"),
			session.conversationId,
			"stored context",
			{
				ok: true,
				text: "saved answer",
				thinking: "private thoughts",
				files: [{ name: "\u6587\u202e\u4ef6'(*).svg", data: bytes }],
			},
		);
		const stored = await app.book.history(session.conversationId);
		const [request, answer] = stored?.messages ?? [];
		const file = answer?.files[0]?.id;
		if (!request || !answer || !file)
			throw new Error("missing task test fixture");
		const { id: first, turnId: turn } = request;
		const reply = answer.id;
		const assigned = await app.book.change(
			{ id: task.id, version },
			{ kind: "assign", agent: "guide" },
		);
		const next = await prepare(assigned);
		const archived = await app.book.change(
			{ id: task.id, version: next.version },
			{ kind: "archive" },
		);
		const history = `${route}/history`;
		const page = (await (
			await rest(app, `${history}?limit=1`)
		).json()) as TaskHistoryView;
		expect(page).toEqual({
			session,
			messages: [
				{
					id: first,
					turnId: turn,
					role: "user",
					text: "stored context",
					at: expect.any(String),
					files: [],
				},
			],
			next: first,
		});
		const end = (await (
			await rest(app, `${history}?after=${page.next}`)
		).json()) as TaskHistoryView;
		expect(end).toEqual({
			session,
			messages: [
				{
					id: reply,
					turnId: turn,
					role: "assistant",
					text: "saved answer",
					at: expect.any(String),
					files: [
						{ id: file, name: "\u6587\u4ef6'(*).svg", size: bytes.length },
					],
				},
			],
		});
		const download = `${route}/files/${file}`;
		const result = await rest(app, download, {
			origin: null,
			headers: { "sec-fetch-dest": "image" },
		});
		expect(result.status).toBe(200);
		expect(result.headers.get("content-disposition")).toBe(
			"attachment; filename*=UTF-8''%E6%96%87%E4%BB%B6%27%28%2A%29.svg",
		);
		expect(result.headers.get("cache-control")).toContain("no-store");
		expect(result.headers.get("content-type")).toBe("application/octet-stream");
		expect(result.headers.get("x-content-type-options")).toBe("nosniff");
		expect(result.headers.get("content-security-policy")).toContain("sandbox");
		expect(await result.bytes()).toEqual(bytes);
		for (const query of [
			"limit=0",
			"limit=1.5",
			"limit=51",
			"limit=1&limit=2",
			"after=",
			"after=missing",
		])
			expect((await rest(app, `${history}?${query}`)).status).toBe(400);
		expect(
			(await rest(app, `${target(next.session)}/history?after=${first}`))
				.status,
		).toBe(400);
		const different = await app.book.create();
		for (const url of [history, download]) {
			expect((await rest(app, url, { who: "other" })).status).toBe(404);
			expect((await rest(app, url.replace(task.id, different.id))).status).toBe(
				404,
			);
		}
		for (const url of [
			`${target(next.session)}/files/${file}`,
			`${route}/files/..%2Fprivate`,
			`files/${file}`,
		])
			expect((await rest(app, url)).status).toBe(404);
		expect(await app.book.get(task.id)).toEqual(archived);
		expect(app.turns.length).toBe(before);
	});
});

describeDb("task conversations across hosts", taskRestartCases);

describeDb("localized task conversations", () => {
	test("handoff labels use the host locale without translating stored values or accepting an approval", async () => {
		const local = await boot("zh-TW");
		try {
			const draft = await local.book.create({
				title: "Budget $&",
				description: "Task: totals",
			});
			const assigned = await local.book.change(draft, {
				kind: "assign",
				agent: "scout",
				handoff: "yes",
			});
			const created = await local.book.change(assigned, { kind: "newSession" });
			const session = created.sessions[0];
			if (!session) throw new Error("missing conversation");
			const route = `${path(created.id)}/${session.conversationId}`;
			const response = await rest(
				local,
				`${route}/start`,
				post(revision(created)),
			);
			expect(response.status).toBe(200);
			const history = await rest(local, `${route}/history`);
			const page = (await history.json()) as TaskHistoryView;
			const text =
				"\u4efb\u52d9\uff1aBudget $&\n\n\u8aaa\u660e\uff1aTask: totals\n\n\u4ea4\u63a5\u6458\u8981\uff1ayes";
			expect(page.messages[0]).toMatchObject({ role: "handoff", text });
			expect(local.turns[0]?.text).toEndWith(text);
			expect(local.turns[0]?.provenance).toBe("handoff");
			expect(local.turns[0]?.confirmed).not.toBe(true);
		} finally {
			await local.stop();
		}
	}, 30_000);
});
