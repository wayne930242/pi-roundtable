import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, IDENTITY, TASK_LEDGER, taskLedger } from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import type { RoomsView, TaskDetailView, TasksView } from "../api-types.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { admitAs, refuse } from "../verifier.ts";
import { WEB_APP } from "../web-app.ts";
import { webConsole } from "../web-plugin.ts";

const principal = (name: string) => `task-web-${name}`;

async function boot({
	openCoordinator = true,
	ledger = true,
	mixed = false,
} = {}) {
	const dataDir = mkdtempSync(join(tmpdir(), "web-tasks-"));
	const socket = join(dataDir, "app.sock");
	const assetDir = join(dataDir, "assets");
	mkdirSync(assetDir);
	writeFileSync(join(assetDir, "index.html"), "<html>app</html>");
	let turns = 0;
	// The same assertion resolves to another owner by the time the write is rechecked.
	const switching = {
		provider: "tasks",
		subject: "switching",
		name: "Changing",
	};
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: crypto.randomUUID() },
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: ["owner", "other", "gated", "switching"].map((name) => ({
					name,
					principal: principal(name),
					identities: [`tasks:${name}`],
				})),
				admins: { identities: ["tasks:admin"] },
				members: { identities: ["tasks:member"] },
				provisioning: { app: "admitted" },
			},
			agents: ["guide", "scout", "retired"].map((name) => ({
				name,
				displayName: `Knight ${name}`,
				prompt: `Private instructions for ${name}`,
				...(mixed && name === "retired" && { fixedEntry: true }),
			})),
			coordinator: "guide",
		},
		plugins: [
			...(ledger ? [taskLedger()] : []),
			webConsole({
				dataDir,
				assetDir,
				origin: ORIGIN,
				admission: "access",
				panes: { owner: ["rooms", "profile"], member: ["profile"] },
				appearance: { openCoordinator },
				verifier(request) {
					const name = request.headers.get("x-actor");
					if (!name) return refuse("not signed in");
					if (name === "switching") return admitAs(switching);
					return admitAs({ provider: "tasks", subject: name, name });
				},
			}),
			{
				name: "task-probe",
				requires: [WEB_APP],
				setup({ services }) {
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async (viewer) => {
							if (viewer.principalId === principal("switching"))
								switching.subject = "other";
							return viewer.principalId !== principal("gated");
						},
					});
					return {
						events: {
							turnStarted: () => {
								turns++;
							},
						},
					};
				},
			},
		],
	});
	return {
		socket,
		services: host.context.services,
		turns: () => turns,
		async stop() {
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}

const post = (input: unknown) => ({
	method: "POST",
	body: JSON.stringify(input),
});

describeDb("task metadata in the owner app", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		app = await boot();
		const { directory, team } = app.services.get(AGENTS);
		await until(async () => directory.agent("retired"));
		await team.archive(undefined, "retired");
	}, 30_000);
	afterAll(async () => app?.stop());

	async function detail(path: string, input?: unknown) {
		const response = await rest(
			app,
			path,
			input === undefined ? {} : post(input),
		);
		expect(response.status).toBe(200);
		return (await response.json()) as TaskDetailView;
	}
	async function list(query = "", who = "owner") {
		const response = await rest(
			app,
			`tasks?query=${encodeURIComponent(query)}`,
			{ who },
		);
		expect(response.status).toBe(200);
		return (await response.json()) as TasksView;
	}

	test("a write cannot follow a change of principal during admission", async () => {
		const response = await rest(app, "tasks", {
			...post({ title: "No switch" }),
			who: "switching",
		});
		expect(response.status).toBe(404);
		for (const who of ["switching", "other"]) {
			const book = app.services
				.get(TASK_LEDGER)
				.forOwner(await app.services.get(IDENTITY).speakerFor(principal(who)));
			expect(await book.list()).toEqual([]);
		}
	});

	test("an old tab cannot read or write the newly signed-in owner's book", async () => {
		const headers = { "x-task-principal": principal("other") };
		const title = "Draft from a different tab";
		const statuses = [];
		for (const path of ["tasks?previews=1", "tasks/status"])
			statuses.push((await rest(app, path, { headers })).status);
		statuses.push(
			(await rest(app, "tasks", { headers, ...post({ title }) })).status,
		);
		const current = await rest(app, "tasks", { who: "other", headers });
		expect(current.status).toBe(200);
		expect(statuses).toEqual([403, 403, 403]);
		for (const who of ["owner", "other"])
			expect((await list(title, who)).tasks).toEqual([]);
		expect(app.turns()).toBe(0);
	});

	test("blank, edit, assign and record progress without opening a room, session or turn", async () => {
		const rooms = async () =>
			((await (await rest(app, "rooms")).json()) as RoomsView).rooms.map(
				(r) => r.key,
			);
		const before = await rooms();
		expect(before).toContain("app:agent.guide");
		const { rules } = await list();
		expect(rules.map((r) => r.name).sort()).toEqual(["guide", "scout"]);
		for (const rule of rules) {
			expect(rule).toEqual({
				name: rule.name,
				displayName: `Knight ${rule.name}`,
				character: expect.any(Object),
			});
		}
		expect(JSON.stringify(rules)).not.toContain("Private instructions");
		const blank = await detail("tasks", {});
		expect(blank).toMatchObject({
			title: "",
			description: "",
			assignee: null,
			status: "open",
			version: 1,
			sessions: [],
		});
		const path = `tasks/${blank.id}`;
		const edit = await detail(path, {
			version: 1,
			change: { kind: "edit", title: "Book", description: "" },
		});
		const assigned = await detail(path, {
			version: edit.version,
			change: { kind: "assign", agent: "scout", handoff: "Start here" },
		});
		expect(assigned).toMatchObject({
			assignee: "scout",
			handoff: "Start here",
			assignmentVersion: 3,
			sessions: [],
		});
		const updated = await detail(path, {
			version: 3,
			change: { kind: "progress", text: "Check 10%_done" },
		});
		expect(updated.progress).toBe("Check 10%_done");
		const changed = await detail(path, {
			version: 4,
			change: { kind: "assign", agent: "guide", handoff: "Summary" },
		});
		expect(changed).toMatchObject({
			assignee: "guide",
			handoff: "Summary",
			progress: "",
			sessions: [],
		});
		const done = await detail(path, {
			version: 5,
			change: { kind: "complete" },
		});
		expect(done.status).toBe("completed");
		const { history, ...summary } = done;
		expect((await list("10%_DONE")).tasks).toEqual([summary]);
		expect((await list("10%_other")).tasks).toEqual([]);
		expect(history.map((event) => event.change.kind)).toEqual([
			"create",
			"edit",
			"assign",
			"progress",
			"assign",
			"complete",
		]);
		for (const date of [
			summary.createdAt,
			summary.updatedAt,
			...history.map((e) => e.at),
		])
			expect(new Date(date).toISOString()).toBe(date);
		const archived = await detail(path, {
			version: 6,
			change: { kind: "archive" },
		});
		expect((await list("10%_done")).tasks).toMatchObject([
			{ id: blank.id, status: "archived" },
		]);
		expect(await detail(path)).toEqual(archived);
		expect(
			(await detail(path, { version: 7, change: { kind: "reopen" } })).status,
		).toBe("open");
		expect(
			await detail(path, {
				version: 8,
				change: { kind: "assign", agent: null },
			}),
		).toMatchObject({ assignee: null, sessions: [], handoff: "" });
		expect(await rooms()).toEqual(before);
		expect(app.turns()).toBe(0);
	});

	test("only the signed-in owner sees the book; all routes use the gate, owner tier and Origin", async () => {
		const task = await detail("tasks", {
			title: "Ada only",
			description: "Private note",
			assignee: "scout",
		});
		expect(task).toMatchObject({ assignee: "scout", sessions: [] });
		const path = `tasks/${task.id}`;
		const change = post({ version: 1, change: { kind: "complete" } });
		for (const who of ["member", "admin", "gated"]) {
			expect((await rest(app, "session", { who })).status).toBe(200);
			for (const route of ["tasks", path]) {
				for (const init of [{}, change]) {
					const response = await rest(app, route, { ...init, who });
					expect(response.status).toBe(who === "gated" ? 403 : 404);
					if (who === "gated")
						expect(await response.json()).toMatchObject({ gate: true });
					else expect(await response.text()).not.toContain("Private note");
				}
			}
		}
		expect((await rest(app, "tasks", { who: "" })).status).toBe(403);
		for (const origin of [null, "https://other.example.test"]) {
			expect((await rest(app, "tasks", { ...post({}), origin })).status).toBe(
				403,
			);
			expect((await rest(app, path, { ...change, origin })).status).toBe(403);
		}
		expect((await list("Ada only", "other")).tasks).toEqual([]);
		const spoof = await rest(app, `tasks?principalId=${principal("owner")}`, {
			who: "other",
		});
		expect(await spoof.json()).toMatchObject({ tasks: [] });
		for (const init of [{}, change]) {
			const other = { ...init, who: "other" };
			const hidden = await rest(app, path, other);
			const missing = await rest(app, `tasks/${crypto.randomUUID()}`, other);
			expect(hidden.status).toBe(404);
			expect(await hidden.text()).toBe(await missing.text());
		}
		expect(await detail(path)).toEqual(task);
	});

	test("old links remain in the owner's history after reassignment, not as rooms or other owners' tasks", async () => {
		const speaker = await app.services
			.get(IDENTITY)
			.speakerFor(principal("owner"));
		const book = app.services.get(TASK_LEDGER).forOwner(speaker);
		const first = await book.create({
			title: "Old assignment",
			assignee: "scout",
		});
		const linked = await book.change(first, { kind: "newSession" });
		const old = linked.sessions[0];
		if (!old) throw new Error("missing session link");
		const next = await detail(`tasks/${first.id}`, {
			version: linked.version,
			change: { kind: "assign", agent: "guide" },
		});
		expect(next.sessions).toEqual([
			{
				conversationId: old.conversationId,
				taskId: first.id,
				agent: "scout",
				assignmentVersion: linked.assignmentVersion,
				createdAt: old.createdAt.toISOString(),
			},
		]);
		expect(next.history[1]?.change).toEqual({ kind: "newSession" });
		expect((await list("Old assignment")).tasks[0]?.sessions).toEqual(
			next.sessions,
		);
		expect(await book.resolveSession(old.conversationId)).toBeUndefined();
		expect(
			(await rest(app, `rooms/agenttask%3A${old.conversationId}/messages`))
				.status,
		).toBe(404);
		expect(
			(await rest(app, `tasks/${first.id}`, { who: "other" })).status,
		).toBe(404);
		expect(app.turns()).toBe(0);
	});

	test("rejects malformed inputs, extra authority, execution, invalid transitions and stale versions", async () => {
		for (const input of [
			[],
			null,
			{ principalId: principal("other") },
			{ title: 3 },
			{ description: null },
			{ assignee: "retired" },
			{ assignee: "missing" },
			{ title: "\0" },
		])
			expect((await rest(app, "tasks", post(input))).status).toBe(400);
		const task = await detail("tasks", { assignee: "guide" });
		const path = `tasks/${task.id}`;
		for (const change of [
			null,
			{},
			[],
			{ kind: "newSession" },
			{ kind: "assign", agent: "retired" },
			{ kind: "assign", agent: false },
			{ kind: "assign", agent: null, handoff: 1 },
			{ kind: "progress" },
			{ kind: "edit", title: "Book" },
			{ kind: "complete", principalId: principal("other") },
		])
			expect((await rest(app, path, post({ version: 1, change }))).status).toBe(
				400,
			);
		const change = { kind: "complete" };
		for (const version of [undefined, 0, 1.1, "1", Number.MAX_SAFE_INTEGER + 1])
			expect((await rest(app, path, post({ version, change }))).status).toBe(
				400,
			);
		expect(
			(
				await rest(
					app,
					path,
					post({ version: 1, change, id: crypto.randomUUID() }),
				)
			).status,
		).toBe(400);
		expect(await detail(path)).toEqual(task);
		expect(
			(await rest(app, `${path}/extra`, post({ version: 1, change }))).status,
		).toBe(404);
		const done = await detail(path, { version: 1, change });
		expect((await rest(app, path, post({ version: 1, change }))).status).toBe(
			409,
		);
		expect((await rest(app, path, post({ version: 2, change }))).status).toBe(
			409,
		);
		expect(await detail(path)).toEqual(done);
		expect(app.turns()).toBe(0);
	});

	test("the owner's board can preview the last message without another turn or exposing it to another owner", async () => {
		const speaker = await app.services
			.get(IDENTITY)
			.speakerFor(principal("owner"));
		const book = app.services.get(TASK_LEDGER).forOwner(speaker);
		const task = await book.change(
			await book.create({ title: "Board preview", assignee: "scout" }),
			{ kind: "newSession" },
		);
		const link = task.sessions[0];
		const team = app.services.get(AGENTS).team;
		if (!link || !team.taskConversation)
			throw new Error("missing task conversation");
		const chat = await team.taskConversation(
			speaker,
			book,
			link.conversationId,
		);
		await chat.run("Check the answers.");
		const page = await book.history(link.conversationId);
		const last = page?.messages.at(-1);
		if (!page || !last) throw new Error("missing conversation history");
		const before = app.turns();
		const path = "tasks?previews=1&query=Board%20preview";
		const result = (await (await rest(app, path)).json()) as TasksView;
		expect(result.tasks[0]?.sessions[0]?.preview).toEqual({
			text: last.text,
			at: last.at.toISOString(),
			count: page.messages.length,
		});
		expect(
			(await list("Board preview")).tasks[0]?.sessions[0]?.preview,
		).toBeUndefined();
		const other = (await (
			await rest(app, path, { who: "other" })
		).json()) as TasksView;
		expect(other.tasks).toEqual([]);
		expect(app.turns()).toBe(before);
	});
});

describeDb("mixed host assignment targets", () => {
	test("both lists and direct writes exclude fixed entries without hiding their rooms", async () => {
		const app = await boot({ mixed: true });
		try {
			await until(async () =>
				app.services.get(AGENTS).directory.agent("retired"),
			);
			for (const path of ["tasks", "tasks?limit=5"]) {
				const response = await rest(app, path, {
					headers: { "x-task-principal": principal("owner") },
				});
				expect(response.status).toBe(200);
				const { rules } = (await response.json()) as TasksView;
				expect(rules.map((rule) => rule.name)).toEqual(["scout"]);
			}
			for (const assignee of ["guide", "retired"]) {
				expect(
					(await rest(app, `rooms/app%3Aagent.${assignee}/messages`)).status,
				).toBe(200);
				expect((await rest(app, "tasks", post({ assignee }))).status).toBe(400);
			}
		} finally {
			await app.stop();
		}
	}, 30_000);
});

describeDb("the app without a task workspace", () => {
	for (const off of [{ openCoordinator: false }, { ledger: false }]) {
		test(`no task routes with ${JSON.stringify(off)}; the old room still opens`, async () => {
			const app = await boot(off);
			try {
				await until(async () =>
					app.services.get(AGENTS).directory.agent("guide"),
				);
				expect(
					(await rest(app, "rooms/app%3Aagent.guide/messages")).status,
				).toBe(200);
				for (const path of ["tasks", `tasks/${crypto.randomUUID()}`]) {
					expect((await rest(app, path)).status).toBe(404);
					expect((await rest(app, path, post({}))).status).toBe(404);
				}
			} finally {
				await app.stop();
			}
		}, 30_000);
	}
});
