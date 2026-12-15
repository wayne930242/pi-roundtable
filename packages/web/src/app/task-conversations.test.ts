import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	IDENTITY,
	type LedgerTask,
	TASK_LEDGER,
	type TurnRequest,
	type TurnResult,
	taskLedger,
} from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import type {
	TaskHistoryView,
	TaskSessionReceipt,
	TaskSessionView,
} from "../api-types.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { admitAs, refuse } from "../verifier.ts";
import { WEB_APP } from "../web-app.ts";
import { webConsole } from "../web-plugin.ts";

const principal = (name: string) => `task-runs-${name}`;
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

async function boot() {
	const dataDir = mkdtempSync(join(tmpdir(), "task-runs-"));
	const socket = join(dataDir, "app.sock");
	const assetDir = join(dataDir, "assets");
	mkdirSync(assetDir);
	writeFileSync(join(assetDir, "index.html"), "<html>app</html>");
	const turns: TurnRequest[] = [];
	const stops: string[] = [];
	const holds: string[] = [];
	const pending = new Map<string, (value: TurnResult) => void>();
	const switching = { provider: "runs", subject: "switch", name: "Switch" };
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: crypto.randomUUID() },
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: ["owner", "other", "gated", "switch"].map((name) => ({
					name,
					principal: principal(name),
					identities: [`runs:${name}`],
				})),
				admins: { identities: ["runs:admin"] },
				members: { identities: ["runs:member"] },
				provisioning: { app: "admitted" },
			},
			agents: ["guide", "scout"].map((name) => ({
				name,
				displayName: name,
				prompt: "private instructions",
			})),
			coordinator: "guide",
		},
		runtime: {
			async runTurn(request) {
				turns.push(request);
				if (request.text.includes("hold-open"))
					return new Promise<TurnResult>((resolve) =>
						pending.set(request.channel, resolve),
					);
				if (request.text.includes("fail-turn"))
					return {
						ok: false,
						error: new Error("private failure /private/error"),
					};
				return {
					ok: true,
					text: "visible answer",
					thinking: "private reasoning",
				};
			},
			stop(channel) {
				stops.push(channel);
				const finish = pending.get(channel);
				if (!finish) return false;
				pending.delete(channel);
				finish({ ok: false, stopped: true, error: new Error("private stop") });
				return true;
			},
			heldActions: async (channel) => {
				holds.push(channel);
				return undefined;
			},
			steer: async () => false,
			startFresh: async () => undefined,
			deleteConversation: async () => undefined,
			pendingConfirmation: () => undefined,
			recentTranscript: async () => [
				{ role: "assistant", text: "private runtime transcript" },
			],
		},
		plugins: [
			taskLedger(),
			webConsole({
				dataDir,
				assetDir,
				origin: ORIGIN,
				admission: "access",
				panes: { owner: ["rooms", "profile"], member: ["profile"] },
				appearance: { openCoordinator: true },
				verifier(request) {
					const name = request.headers.get("x-actor");
					if (!name) return refuse("not signed in");
					if (name === "switch") {
						switching.subject = name;
						return admitAs(switching);
					}
					return admitAs({ provider: "runs", subject: name, name });
				},
			}),
			{
				name: "task-proof",
				requires: [WEB_APP],
				setup({ services }) {
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async (viewer) => {
							if (viewer.principalId === principal("switch"))
								switching.subject = "other";
							return viewer.principalId !== principal("gated");
						},
					});
					return {};
				},
			},
		],
	});
	const { services } = host.context;
	const { team, directory } = services.get(AGENTS);
	await until(async () => directory.agent("scout"));
	const speaker = await services.get(IDENTITY).speakerFor(principal("owner"));
	const ledger = services.get(TASK_LEDGER);
	return {
		socket,
		turns,
		holds,
		stops,
		pending,
		speaker,
		team,
		book: ledger.forOwner(speaker),
		switchBook: ledger.forOwner(
			await services.get(IDENTITY).speakerFor(principal("switch")),
		),
		seedTaskTurn: host.seedTaskTurn,
		onboarding: services.get(WEB_APP).onboarding,
		async stop() {
			for (const finish of pending.values())
				finish({ ok: true, text: "cleanup" });
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}

describeDb("the owner's task conversations over HTTP", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		app = await boot();
	}, 30_000);
	afterAll(async () => app?.stop());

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
		expect(app.holds.length).toBe(checks);
		expect(app.turns.length).toBe(before + 1);
		const request = app.turns[before];
		expect(request?.provenance).toBe("handoff");
		expect(request?.byMessage).not.toBe(true);
		expect(request?.confirmed).not.toBe(true);
		for (const text of [task.title, task.description, task.handoff])
			expect(request?.text).toContain(text);
		expect(request?.text).not.toContain("private");
		expect(request?.text).not.toContain(
			previous.sessions[0]?.conversationId ?? "",
		);
	});

	test("a long turn stops independently, not the knight's other session or its room", async () => {
		const task = await app.book.create({ assignee: "scout" });
		const first = await prepare(task);
		const second = await prepare({ ...task, version: first.version });
		const a = target(first.session);
		const b = target(second.session);
		const input = {
			version: second.version,
			assignmentVersion: task.assignmentVersion,
		};
		const stop = post({ assignmentVersion: task.assignmentVersion });
		const channel = `agenttask:${first.session.conversationId}`;
		const long = rest(app, `${a}/send`, post({ ...input, text: "hold-open" }));
		try {
			await until(async () => app.pending.get(channel));
			expect((await rest(app, `${a}/start`, post(input))).status).toBe(409);
			const fast = await rest(
				app,
				`${b}/send`,
				post({ ...input, text: "separate" }),
			);
			expect(await fast.json()).toMatchObject({
				session: second.session,
				status: "answered",
			});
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
			expect(await (await rest(app, `${a}/stop`, stop)).json()).toEqual({
				stopped: true,
			});
			expect(await (await long).json()).toEqual({
				...first,
				version: second.version,
				status: "stopped",
			});
			expect(app.stops.slice(-2)).toEqual([
				`agenttask:${second.session.conversationId}`,
				channel,
			]);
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
