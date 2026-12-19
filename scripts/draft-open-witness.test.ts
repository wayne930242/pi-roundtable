import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TransactionSQL } from "bun";
import type {
	ArchivedHistoryView,
	TaskDetailView,
	TaskWorkSource,
} from "../packages/web/src/api-types.ts";
import { until } from "../packages/web/src/testing/app-fixture.ts";
import { rest } from "../packages/web/src/testing/e-host.ts";
import { bootHandoff } from "../packages/web/src/testing/work-handoff-host.ts";
import { AgentStatements } from "../src/core/agents/agent-statements.ts";
import { agentRoomKey, groupRoomKey } from "../src/core/agents/team-keys.ts";
import { channelKey } from "../src/core/contract/surface.ts";
import { standingSchedules } from "../src/core/modules/schedules/standing.ts";
import type { LedgerTask } from "../src/core/modules/task-ledger/ledger.ts";
import { CONVERSATIONS } from "../src/core/plugin-api/services.ts";
import {
	adoptTestDatabase,
	describeDb,
	testDatabaseUrl,
} from "../src/core/testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "../src/core/testing/fixture-database.ts";

function must<T>(value: T | undefined) {
	if (!value) throw Error("missing opening fixture");
	return value;
}

const document = "Confirmed branch instructions";
const hidden = "excluded source";

describeDb("first manual opening of a source-dependent draft", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	let db: ScratchDatabase;
	beforeAll(async () => {
		// Identically named rooms in two teams deny both teams a source. Keep
		// this host's seeded agents out of the other suites' shared database.
		db = await scratchDatabase();
		const shared = testDatabaseUrl;
		try {
			adoptTestDatabase(db.url);
			app = await bootHandoff({ campaigns: true });
		} finally {
			adoptTestDatabase(shared);
		}
	}, 30000);
	afterAll(async () => {
		try {
			await app?.stop();
		} finally {
			await db?.drop();
		}
	});
	afterEach(() => {
		delete app.controls.hide;
		delete app.controls.hideTitle;
	});
	const http = (path: string, body?: unknown) =>
		rest(app, path, {
			who: "owner",
			headers: { "x-task-principal": encodeURIComponent(app.owner) },
			...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
		});
	const start = (task: LedgerTask) =>
		http(`tasks/${task.id}/start`, {
			version: task.version,
			assignmentVersion: task.assignmentVersion,
			requestId: crypto.randomUUID(),
			confirmStandingOnce: task.standingReview,
		});
	async function source(
		kind: "room" | "archive" | "thread" | "group" = "room",
	) {
		const archive = kind === "archive";
		if (archive)
			await app.team.createAgent(app.speaker, {
				name: "origin",
				displayName: "Origin",
				prompt: "Source.",
			});
		if (kind === "group" && !app.directory.group("pair"))
			await app.team.createGroup({
				name: "pair",
				displayName: "Pair",
				members: ["guide", "scout"],
			});
		const parent =
			kind === "group"
				? groupRoomKey(app.surface, "pair")
				: agentRoomKey(app.surface, archive ? "origin" : "guide");
		const room =
			kind === "thread"
				? channelKey(app.surface, (await app.threads.open(parent, "input")).id)
				: parent;
		await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "original",
			principalId: app.owner,
		});
		if (archive) await app.team.archive(undefined, "origin");
		const list = await http(archive ? "archive/history" : "tasks/sources");
		expect(list.status).toBe(200);
		const { entries } = (await list.json()) as ArchivedHistoryView;
		const { generation, segment } = must(entries.find((e) => e.room === room));
		const link: TaskWorkSource = {
			kind: archive ? "archive" : "room",
			room,
			generation,
			segment,
		};
		return { room, parent, link };
	}
	async function draft(source: TaskWorkSource) {
		const created = await http("tasks", {
			assignee: "scout",
			description: document,
			work: { source },
		});
		expect(created.status).toBe(200);
		const { id } = (await created.json()) as TaskDetailView;
		return must(await app.book.get(id));
	}

	// FOR SHARE allows all the Web reads, but stalls the actual newSession writer.
	async function duringWait(task: LedgerTask, change: () => Promise<void>) {
		const { sql } = db;
		let opening: Promise<Response> | undefined;
		try {
			await sql.begin(async (tx) => {
				const [holder] =
					await tx`SELECT pg_backend_pid() AS pid FROM ledger_tasks
					WHERE owner_id=${app.owner} AND id=${task.id} FOR SHARE`;
				opening = start(task);
				expect(await blockedBy(holder.pid, opening)).toBeTrue();
				await change();
			});
		} finally {
			await opening;
		}
		return must(opening);
	}

	async function effects(task: LedgerTask) {
		const { sql } = db;
		const [rows] =
			await sql`WITH links AS (SELECT conversation_id FROM ledger_events
			WHERE task_id=${task.id} AND owner_id=${app.owner})
			SELECT (SELECT count(*)::int FROM links JOIN ledger_messages USING (conversation_id)) AS messages,
				(SELECT count(*)::int FROM links JOIN ledger_turn_requests USING (conversation_id)) AS claims,
				(SELECT count(*)::int FROM links JOIN ledger_campaigns USING (conversation_id)) AS admissions,
				(SELECT count(*)::int FROM links JOIN ledger_status_cards USING (conversation_id)) AS cards`;
		const saved = must(await app.book.get(task.id));
		return {
			...rows,
			turns: app.turns.length,
			initial: saved.work?.initial,
			events: saved.history.length,
			sessions: saved.sessions.length,
		};
	}
	async function denied(task: LedgerTask, send: () => Promise<Response>) {
		const before = await effects(task);
		const response = await send();
		expect({ status: response.status, ...(await effects(task)) }).toEqual({
			status: 404,
			...before,
		});
		expect(await response.text()).not.toContain(document);
		expect(await app.book.get(task.id)).toEqual(task);
		expect((await http(`tasks/${task.id}`)).status).toBe(404);
	}

	// Use the same three statements as the team store, with an explicit transaction
	// so a writer can pause after the insert but before its commit.
	type Writer = "seed" | "agent" | "group";
	async function insert(
		tx: TransactionSQL,
		team: string,
		via: Writer,
		name: string,
	) {
		const create = new AgentStatements(tx, team);
		const base = { name, displayName: name, channelId: null };
		if (via === "group")
			return create.insertGroup({ ...base, members: ["a", "b"], host: "a" });
		const seed = { ...base, prompt: "Test", avatarPrompt: "" };
		if (via === "seed") return create.insertSeed(seed);
		return create.insertAgent({
			...seed,
			avatarHash: null,
			character: null,
			parent: null,
			origin: null,
			preset: null,
		});
	}

	// A third connection must see a real wait for this transaction, not elapsed time.
	async function blockedBy(pid: number, operation: Promise<unknown>) {
		let finished = false;
		const finish = () => {
			finished = true;
		};
		void operation.then(finish, finish);
		return until(async () => {
			const [blocked] =
				await db.sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
				AND ${pid} = ANY(pg_blocking_pids(pid))`;
			if (blocked) return true;
			if (finished) return false;
		});
	}

	async function removeForeign(team: string) {
		await db.sql`DELETE FROM agents WHERE guild_id=${team}`;
		await db.sql`DELETE FROM agent_groups WHERE guild_id=${team}`;
	}

	for (const via of ["seed", "agent", "group"] as const) {
		const name = via === "group" ? "pair" : "guide";
		const kind = via === "group" ? "group" : "room";
		test(`${via}: a namesake writer wins before confirmation, leaving no opening`, async () => {
			const task = await draft((await source(kind)).link);
			const team = crypto.randomUUID();
			let opening: Promise<Response> | undefined;
			let blocked = false;
			let unlocked = false;
			try {
				await denied(task, async () => {
					await db.sql.begin(async (tx) => {
						const [{ pid }] = await tx`SELECT pg_backend_pid() AS pid`;
						await insert(tx, team, via, name);
						opening = start(task);
						blocked = await blockedBy(pid, opening);
						// The opener must wait for the name before locking the source row.
						const table =
							via === "group" ? db.sql`agent_groups` : db.sql`agents`;
						const [free] = await db.sql`SELECT 1 FROM ${table}
							WHERE guild_id=${app.team.teamId} AND name=${name} FOR UPDATE SKIP LOCKED`;
						unlocked = !!free;
					});
					return must(opening);
				});
				expect({ blocked, unlocked }).toEqual({
					blocked: true,
					unlocked: true,
				});
			} finally {
				await opening;
				await removeForeign(team);
			}
		});

		for (const stage of ["confirmation", "dispatch"]) {
			test(`${via}: a namesake waits for ${stage}, not other names or kinds`, async () => {
				const task = await draft((await source(kind)).link);
				const before = app.turns.length;
				const team = crypto.randomUUID();
				const unrelated = crypto.randomUUID();
				const dispatch = stage === "dispatch";
				const owner = app.ledger.forOwner;
				const open = must(app.team.taskConversation),
					submit = must(open.withSubmission);
				let writer: Promise<unknown> | undefined;
				let blocked = false;
				app.ledger.forOwner = (speaker) => {
					const book = owner(speaker),
						startDraft = book.startDraft;
					book.startDraft = (target, input) =>
						startDraft(target, {
							...input,
							async checkSession(tx) {
								const valid = await must(input.checkSession)(tx);
								const [published] =
									await tx`SELECT 1 FROM ledger_status_cards JOIN ledger_turn_requests USING (lease)
								WHERE request_id=${input.requestId}`;
								if (valid && !writer && !!published === dispatch) {
									const [{ pid }] = await tx`SELECT pg_backend_pid() AS pid`;
									await db.sql.begin(async (other) => {
										await other`SET LOCAL lock_timeout='1s'`;
										await insert(other, unrelated, via, "unrelated");
										await insert(
											other,
											unrelated,
											via === "group" ? "agent" : "group",
											name,
										);
									});
									writer = db.sql.begin((other) =>
										insert(other, team, via, name),
									);
									blocked = await blockedBy(pid, writer);
								}
								return valid;
							},
						});
					return book;
				};
				// Let the waiting writer commit before the next check outside the transaction.
				open.withSubmission = (speaker, manager, request, run) =>
					submit(speaker, manager, request, async (version) => {
						await writer;
						return run(version);
					});
				app.controls.during = async () => {
					await writer;
				};
				try {
					const result = await start(task);
					expect({
						blocked,
						status: result.status,
						...(await effects(task)),
					}).toMatchObject({
						blocked: true,
						status: 404,
						initial: { document },
						events: 2,
						sessions: 1,
						claims: 1,
						admissions: dispatch ? 1 : 0,
						turns: before + Number(dispatch),
					});
				} finally {
					app.ledger.forOwner = owner;
					open.withSubmission = submit;
					delete app.controls.during;
					await writer;
					await removeForeign(team);
					await removeForeign(unrelated);
				}
			});
		}
	}

	test("archive removed while the confirmation waits leaves no opening or spent request", async () => {
		const task = await draft((await source("archive")).link);
		await denied(task, () =>
			duringWait(task, async () => {
				await app.team.remove("origin");
				expect(app.directory.agent("origin")).toBeUndefined();
			}),
		);
	});

	for (const kind of ["room", "thread"] as const) {
		test(`${kind}: the current registration, including a previously absent thread parent, can veto`, async () => {
			const { parent, link } = await source(kind);
			const registry = app.host.context.services.get(CONVERSATIONS);
			const entry = {
				key: parent,
				kind: "room",
				visibility: "shared",
			} as const;
			if (kind === "thread") await registry.remove?.(parent);
			else await registry.register(entry);
			app.controls.hideTitle = hidden;
			const task = await draft(link);
			try {
				await denied(task, () =>
					duringWait(task, async () => {
						const record =
							kind === "thread"
								? await registry.register({ ...entry, title: hidden })
								: await registry.setTitle(parent, hidden);
						expect(record?.title).toBe(hidden);
					}),
				);
			} finally {
				await registry.setTitle(parent, undefined);
			}
		});
	}

	// Spend a real occurrence but stop it after publication and before admission.
	async function prepared(task: LedgerTask) {
		const request = must(
			await app.book.requestStanding?.({
				taskId: task.id,
				requestId: crypto.randomUUID(),
			}),
		);
		await app.book.confirmStanding?.({
			id: request.id,
			version: request.version,
			taskId: task.id,
			taskVersion: task.version,
			source: null,
			document,
			assignee: "scout",
			schedules: [{ kind: "once", date: "2099-01-02", time: "12:00" }],
		});
		const due = must(standingSchedules(app.ledger));
		const timing = must((await due(new Date("2099-01-02T12:00Z")))[0]);
		const dispatch = must(await timing.claim(undefined));
		const open = must(app.team.taskConversation);
		const submit = must(open.withSubmission);
		open.withSubmission = (speaker, manager, input, run) => {
			const publish = must(manager.startRun);
			manager.startRun = async (id) => {
				const lease = await publish(id);
				await app.book.changeStandingSchedule?.(task.id, 0, "pause");
				return lease;
			};
			return submit(speaker, manager, input, run);
		};
		try {
			await expect(dispatch(() => false)).rejects.toMatchObject({
				code: "denied",
			});
		} finally {
			open.withSubmission = submit;
		}
		const saved = must(await app.book.get(task.id));
		expect(saved.admittedBranch).toBeUndefined();
		expect(await effects(saved)).toMatchObject({
			initial: undefined,
			claims: 1,
			messages: 1,
			admissions: 0,
		});
		return saved;
	}

	test("a reviewed manual start cannot promote a paused, never admitted schedule", async () => {
		const { room, link } = await source();
		const task = await app.book.change(await prepared(await draft(link)), {
			kind: "edit",
			title: "new title",
			description: "reviewed change",
		});
		expect(task.standingReview).toBeString();
		const cid = must(task.sessions[0]).conversationId;
		const history = await app.book.history(cid);
		await denied(task, () =>
			duringWait(task, async () => {
				app.controls.hide = room;
			}),
		);
		expect(await app.book.history(cid)).toEqual(history);
	});

	test("a child of a prepared schedule still needs the exact first message of the branch", async () => {
		const { room, link } = await source("thread");
		const task = await prepared(await draft(link));
		const { conversationId } = must(task.sessions[0]);
		const child = await draft({
			kind: "task",
			taskId: task.id,
			conversationId,
		});
		const { sql } = db;
		await denied(child, () =>
			duringWait(child, async () => {
				const removed =
					await sql`DELETE FROM web_room_messages WHERE id=${link.segment} AND room=${room} RETURNING id`;
				expect(removed).toHaveLength(1);
			}),
		);
		expect(await app.book.get(task.id)).toEqual(task);
	});

	test("the opening holds its source locks until the last synchronous veto", async () => {
		const { room, link } = await source();
		const registry = app.host.context.services.get(CONVERSATIONS);
		await registry.register({ key: room, kind: "room", visibility: "shared" });
		const task = await draft(link);
		const { sql } = db;
		const unlocked = async () => {
			const [available] = await sql`SELECT
				EXISTS (SELECT 1 FROM agents WHERE guild_id=${app.team.teamId} AND name='guide' FOR UPDATE SKIP LOCKED) AS definition,
				EXISTS (SELECT 1 FROM conversations WHERE key=${room} FOR UPDATE SKIP LOCKED) AS registration,
				EXISTS (SELECT 1 FROM web_room_messages WHERE id=${link.segment} FOR UPDATE SKIP LOCKED) AS segment`;
			return available;
		};
		const free = { definition: true, registration: true, segment: true };
		expect(await unlocked()).toEqual(free);
		const owner = app.ledger.forOwner;
		let observed: unknown;
		app.ledger.forOwner = (speaker) => {
			const book = owner(speaker),
				open = book.startDraft;
			book.startDraft = (target, input) =>
				open(target, {
					...input,
					async checkSession(tx) {
						const valid = await must(input.checkSession)(tx);
						if (!observed) {
							const [row] =
								await tx`SELECT work->'initial'->>'document' AS document FROM ledger_tasks WHERE id=${task.id}`;
							observed = {
								valid,
								document: row.document,
								...(await unlocked()),
							};
							app.controls.hide = room;
						}
						return valid;
					},
				});
			return book;
		};
		try {
			await denied(task, () => start(task));
			expect(observed).toEqual({
				valid: true,
				document,
				definition: false,
				registration: false,
				segment: false,
			});
			expect(await unlocked()).toEqual(free);
		} finally {
			app.ledger.forOwner = owner;
		}
	});

	test("revocation just after commit keeps the legal confirmation but does not dispatch it", async () => {
		const { room, link } = await source();
		const task = await draft(link);
		const open = must(app.team.taskConversation),
			submit = must(open.withSubmission);
		const before = app.turns.length;
		open.withSubmission = (speaker, manager, request, run) =>
			submit(speaker, manager, request, (version) => {
				app.controls.hide = room;
				return run(version);
			});
		try {
			expect((await start(task)).status).toBe(404);
		} finally {
			open.withSubmission = submit;
		}
		expect(await effects(task)).toMatchObject({
			initial: { document },
			events: 2,
			sessions: 1,
			claims: 1,
			messages: 0,
			admissions: 0,
			cards: 0,
			turns: before,
		});
		const response = await http(`tasks/${task.id}`);
		expect(response.status).toBe(200);
		expect(await response.text()).not.toContain(room);
		expect((await start(task)).status).toBe(409);
	});

	test("the original confirmation cannot dispatch on a source lost after publication", async () => {
		const { room, link } = await source();
		const task = await draft(link);
		const before = app.turns.length;
		const owner = app.ledger.forOwner;
		let crossed = false;
		app.ledger.forOwner = (speaker) => {
			const book = owner(speaker),
				open = book.startDraft;
			book.startDraft = (target, input) =>
				open(target, {
					...input,
					async checkSession(tx) {
						const [published] =
							await tx`SELECT 1 FROM ledger_status_cards JOIN ledger_turn_requests USING (lease)
						WHERE request_id=${input.requestId}`;
						if (published) {
							app.controls.hide = room;
							crossed = true;
						}
						return must(input.checkSession)(tx);
					},
				});
			return book;
		};
		try {
			const result = await start(task);
			expect(crossed).toBeTrue();
			expect({ status: result.status, ...(await effects(task)) }).toMatchObject(
				{
					status: 404,
					initial: { document },
					events: 2,
					sessions: 1,
					claims: 1,
					messages: 1,
					admissions: 0,
					cards: 1,
					turns: before,
				},
			);
		} finally {
			app.ledger.forOwner = owner;
		}
	});

	test("an unrelated exclusion and a still-allowed title change do not block delivery", async () => {
		const { room, link } = await source();
		const registry = app.host.context.services.get(CONVERSATIONS);
		await registry.register({ key: room, kind: "room", visibility: "shared" });
		const task = await draft(link);
		const before = app.turns.length;
		const result = await duringWait(task, async () => {
			app.controls.hide = agentRoomKey(app.surface, "scout");
			expect((await registry.setTitle(room, "allowed"))?.title).toBe("allowed");
		});
		expect(result.status).toBe(200);
		expect(await effects(task)).toMatchObject({
			initial: { document },
			events: 2,
			sessions: 1,
			claims: 1,
			messages: 2,
			admissions: 1,
			cards: 1,
			turns: before + 1,
		});
	});
});
