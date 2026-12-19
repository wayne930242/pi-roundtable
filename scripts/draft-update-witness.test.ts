import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type {
	ArchivedHistoryView,
	TaskDetailView,
	TaskUpdateInput,
} from "../packages/web/src/api-types.ts";
import { WebSessions } from "../packages/web/src/auth/sessions.ts";
import { until } from "../packages/web/src/testing/app-fixture.ts";
import { rest } from "../packages/web/src/testing/e-host.ts";
import {
	bootHandoff,
	bootLogin,
} from "../packages/web/src/testing/work-handoff-host.ts";
import { agentRoomKey } from "../src/core/agents/team-keys.ts";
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
	if (!value) throw Error("missing draft update fixture");
	return value;
}

const progress = { kind: "progress", text: "owner note" } as const;
const changes = [
	progress,
	{ kind: "edit", title: "revised", description: "new brief" },
	{ kind: "assign", agent: "guide", handoff: "next" },
	{ kind: "complete" },
	{ kind: "archive" },
	{ kind: "reopen" },
] satisfies TaskUpdateInput["change"][];

for (const login of ["verifier", "oidc"]) {
	describeDb(`source-dependent draft writes with ${login}`, () => {
		let db: ScratchDatabase;
		let app: Awaited<ReturnType<typeof bootHandoff>>;
		let sessions: WebSessions;
		let token: string | undefined;
		beforeAll(async () => {
			// Seeded team names must not compete with another host's sources.
			db = await scratchDatabase();
			const shared = testDatabaseUrl;
			try {
				adoptTestDatabase(db.url);
				app = await (login === "oidc"
					? bootLogin(true)
					: bootHandoff({ campaigns: true }));
			} finally {
				adoptTestDatabase(shared);
			}
			sessions = new WebSessions(db.sql, { days: 1 });
		}, 30_000);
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
			delete app.controls.verify;
		});

		const http = (path: string, body?: unknown) =>
			rest(app, path, {
				headers: {
					"x-task-principal": encodeURIComponent(app.owner),
					...(token && { cookie: `__Secure-rt_session=${token}` }),
				},
				...(body !== undefined && {
					method: "POST",
					body: JSON.stringify(body),
				}),
			});
		async function draft() {
			if (login === "oidc")
				token = (await sessions.create(app.actor("owner"), app.owner)).token;
			const room = agentRoomKey(app.surface, "guide");
			await app.log.append({
				room,
				kind: "owner",
				author: "Owner",
				text: "source",
				principalId: app.owner,
			});
			const list = await http("tasks/sources");
			expect(list.status).toBe(200);
			const { entries } = (await list.json()) as ArchivedHistoryView;
			const { generation, segment } = must(
				entries.find((e) => e.room === room),
			);
			const source = { kind: "room", room, generation, segment };
			const created = await http("tasks", {
				work: { source },
				description: "original brief",
				assignee: "scout",
			});
			expect(created.status).toBe(200);
			const { id } = (await created.json()) as TaskDetailView;
			return { task: must(await app.book.get(id)), room, segment };
		}
		const update = (
			{ id, version }: LedgerTask,
			change: TaskUpdateInput["change"] = progress,
		) => http(`tasks/${id}`, { version, change });
		const start = ({ id, version, assignmentVersion }: LedgerTask) =>
			http(`tasks/${id}/start`, {
				version,
				assignmentVersion,
				requestId: crypto.randomUUID(),
			});

		// FOR SHARE admits the route's get, but not the ledger's FOR UPDATE.
		async function waiting(
			task: LedgerTask,
			send: () => Promise<Response>,
			interrupt: () => Promise<void>,
		) {
			const { sql } = db;
			let request: Promise<Response> | undefined;
			try {
				await sql.begin(async (tx) => {
					const [{ pid }] =
						await tx`SELECT pg_backend_pid() AS pid FROM ledger_tasks
						WHERE owner_id=${app.owner} AND id=${task.id} FOR SHARE`;
					request = send();
					await until(async () => {
						const [blocked] =
							await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
							AND ${pid} = ANY(pg_blocking_pids(pid)) AND query LIKE '%ledger_tasks%'`;
						return blocked;
					});
					await interrupt();
				});
			} finally {
				await request;
			}
			return must(request);
		}
		async function unchanged(task: LedgerTask, send: () => Promise<Response>) {
			const before = app.turns.length;
			const response = await send();
			const saved = must(await app.book.get(task.id));
			expect({
				status: response.status,
				turns: app.turns.length,
				saved,
			}).toEqual({ status: 404, turns: before, saved: task });
			expect(await response.json()).toEqual({ error: "There is no such API." });
		}

		if (login === "oidc") {
			test("logout on another host wins while the task is locked", async () => {
				const { task } = await draft();
				await unchanged(task, () =>
					waiting(
						task,
						() => update(task),
						async () => {
							expect(await sessions.end(must(token))).toBeDefined();
						},
					),
				);
			});
			return;
		}

		for (const change of changes) {
			test(`${change.kind}: losing the source while waiting leaves no metadata or event`, async () => {
				const { task: open, room } = await draft();
				const task =
					change.kind === "reopen"
						? await app.book.change(open, { kind: "complete" })
						: open;
				await unchanged(task, () =>
					waiting(
						task,
						() => update(task, change),
						async () => {
							app.controls.hide = room;
						},
					),
				);
			});
		}

		for (const path of ["revision", "transition", "prepare"]) {
			test(`${path}: a change rejected under the lock cannot disclose a conflict after source loss`, async () => {
				const { task: open, room } = await draft();
				const task =
					path === "transition"
						? await app.book.change(open, { kind: "complete" })
						: open;
				const send = () =>
					path === "prepare"
						? http(`tasks/${task.id}/sessions`, {
								version: task.version,
								assignmentVersion: task.assignmentVersion,
							})
						: update({
								...task,
								version: task.version + Number(path === "revision"),
							});
				expect((await send()).status).toBe(409);
				await unchanged(task, () =>
					waiting(task, send, async () => {
						app.controls.hide = room;
					}),
				);
			});
		}

		for (const loss of ["exclusion", "registry", "segment"]) {
			test(`stale start: ${loss} loss at the final login hides even a revision conflict`, async () => {
				const { task, room, segment } = await draft();
				const stale = () => start({ ...task, version: task.version + 1 });
				const registry = app.host.context.services.get(CONVERSATIONS);
				const hidden = "excluded source";
				if (loss === "registry") {
					await registry.register({
						key: room,
						kind: "room",
						visibility: "shared",
					});
					app.controls.hideTitle = hidden;
				}
				let calls = 0;
				app.controls.verify = async () => {
					calls++;
					return undefined;
				};
				expect((await stale()).status).toBe(409);
				const last = calls;
				expect(last).toBeGreaterThan(1);
				calls = 0;
				let revoked = false;
				app.controls.verify = async () => {
					if (++calls === last) {
						if (loss === "exclusion") app.controls.hide = room;
						else if (loss === "registry")
							expect((await registry.setTitle(room, hidden))?.title).toBe(
								hidden,
							);
						else
							expect(
								await db.sql`DELETE FROM web_room_messages WHERE room=${room} AND id=${segment} RETURNING id`,
							).toHaveLength(1);
						revoked = true;
					}
					return undefined;
				};
				try {
					await unchanged(task, async () => {
						const result = await stale();
						expect(revoked).toBeTrue();
						delete app.controls.verify;
						expect((await stale()).status).toBe(404);
						return result;
					});
				} finally {
					if (loss === "registry") await registry.setTitle(room, undefined);
				}
			});
		}

		for (const failure of ["transition", "invalid"]) {
			for (const phase of ["final verifier", "reservation"]) {
				test(`private start: hide ${failure} after source loss at ${phase}`, async () => {
					const { task: open, room } = await draft();
					const closed = failure === "transition";
					const task = await app.book.change(
						open,
						closed ? { kind: "complete" } : { kind: "assign", agent: null },
					);
					let calls = 0;
					app.controls.verify = async () => {
						calls++;
						return undefined;
					};
					const before = app.turns.length;
					const authorized = await start(task);
					expect(authorized.status).toBe(closed ? 409 : 400);
					expect(await authorized.json()).toEqual({
						error: closed
							? "The current task status does not allow this change."
							: "Invalid task request.",
					});
					expect(await app.book.get(task.id)).toEqual(task);
					expect(app.turns).toHaveLength(before);
					const last = calls;
					expect(last).toBeGreaterThan(1);
					const original = app.ledger.forOwner;
					let attempts = 0;
					calls = 0;
					app.controls.verify = async () => {
						if (++calls === last && phase === "final verifier")
							app.controls.hide = room;
						return undefined;
					};
					app.ledger.forOwner = (speaker) => {
						const book = original(speaker),
							begin = book.startDraft;
						book.startDraft = (target, input) => {
							attempts++;
							return begin(target, {
								...input,
								async recheck() {
									await input.recheck();
									if (phase === "reservation") app.controls.hide = room;
								},
							});
						};
						return book;
					};
					try {
						await unchanged(task, async () => {
							const response = await start(task);
							expect(attempts).toBe(1);
							expect(app.controls.hide).toBe(room);
							return response;
						});
					} finally {
						app.ledger.forOwner = original;
					}
				});
			}
		}

		test("the exact segment must survive the wait, not just the source room", async () => {
			const { task, room, segment } = await draft();
			await unchanged(task, () =>
				waiting(
					task,
					() => update(task),
					async () => {
						expect(
							await db.sql`DELETE FROM web_room_messages WHERE room=${room} AND id=${segment} RETURNING id`,
						).toHaveLength(1);
					},
				),
			);
		});

		test("stale start: a concurrent edit and source loss before reservation also hide the conflict", async () => {
			const { task, room } = await draft();
			const before = app.turns.length;
			const original = app.ledger.forOwner;
			let winner: LedgerTask | undefined;
			app.ledger.forOwner = (speaker) => {
				const book = original(speaker),
					open = book.startDraft;
				book.startDraft = (target, input) =>
					open(target, {
						...input,
						async recheck() {
							await input.recheck();
							if (winner) return;
							winner = await app.book.change(task, progress);
							app.controls.hide = room;
						},
					});
				return book;
			};
			try {
				const response = await start(task);
				expect(await app.book.get(task.id)).toEqual(must(winner));
				expect(app.turns).toHaveLength(before);
				expect(response.status).toBe(404);
				expect(await response.json()).toEqual({
					error: "There is no such API.",
				});
			} finally {
				app.ledger.forOwner = original;
			}
		});

		test("the source stays locked through the final synchronous veto on the staged event", async () => {
			const { task, room, segment } = await draft();
			const original = app.ledger.forOwner;
			let observed: unknown;
			app.ledger.forOwner = (speaker) => {
				const book = original(speaker),
					change = book.change;
				book.change = (target, input, guard) =>
					change(
						target,
						input,
						guard && {
							...guard,
							async lock(tx) {
								const valid = await guard.lock(tx);
								const [event] =
									await tx`SELECT version FROM ledger_events WHERE task_id=${task.id} AND version=${task.version + 1}`;
								const [free] =
									await db.sql`SELECT 1 FROM web_room_messages WHERE id=${segment} FOR UPDATE SKIP LOCKED`;
								observed = { valid, version: event?.version, locked: !free };
								app.controls.hide = room;
								return valid;
							},
						},
					);
				return book;
			};
			try {
				await unchanged(task, () => update(task));
				expect(observed).toEqual({
					valid: true,
					version: task.version + 1,
					locked: true,
				});
				expect(
					await db.sql`SELECT 1 FROM web_room_messages WHERE id=${segment} FOR UPDATE SKIP LOCKED`,
				).toHaveLength(1);
			} finally {
				app.ledger.forOwner = original;
			}
		});

		test("an unrelated exclusion leaves one authorized edit after the wait", async () => {
			const { task } = await draft();
			const before = app.turns.length;
			const response = await waiting(
				task,
				() => update(task),
				async () => {
					app.controls.hide = agentRoomKey(app.surface, "scout");
				},
			);
			expect(response.status).toBe(200);
			const saved = must(await app.book.get(task.id));
			expect(saved.version).toBe(task.version + 1);
			expect(saved.progress).toBe(progress.text);
			expect(saved.history).toHaveLength(task.history.length + 1);
			expect(saved.history.at(-1)?.change).toEqual(progress);
			expect(app.turns).toHaveLength(before);
		});

		test("a legal change stays committed when the source disappears before delivery", async () => {
			const { task, room } = await draft();
			const before = app.turns.length;
			const original = app.ledger.forOwner;
			app.ledger.forOwner = (speaker) => {
				const book = original(speaker),
					change = book.change;
				book.change = async (...args) => {
					const result = await change(...args);
					app.controls.hide = room;
					return result;
				};
				return book;
			};
			try {
				const response = await update(task);
				expect(response.status).toBe(404);
				expect(await response.json()).toEqual({
					error: "There is no such API.",
				});
				const saved = must(await app.book.get(task.id));
				expect(saved.version).toBe(task.version + 1);
				expect(saved.progress).toBe(progress.text);
				expect(saved.history).toHaveLength(task.history.length + 1);
				expect(saved.history.at(-1)?.change).toEqual(progress);
				expect(app.turns).toHaveLength(before);
			} finally {
				app.ledger.forOwner = original;
			}
		});

		for (const mode of ["manual", "scheduled"]) {
			test(`${mode}: independent work can change after its source is hidden`, async () => {
				const { task, room } = await draft();
				if (mode === "manual") expect((await start(task)).status).toBe(200);
				else {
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
						document: task.description,
						assignee: "scout",
						schedules: [{ kind: "once", date: "2099-01-02", time: "12:00" }],
					});
					const due = must(standingSchedules(app.ledger));
					const timing = must((await due(new Date("2099-01-02T12:00Z")))[0]);
					await must(await timing.claim(undefined))(() => false);
				}
				const live = must(await app.book.get(task.id));
				if (mode === "manual")
					expect(live.work?.initial?.document).toBe(task.description);
				else {
					expect(live.work?.initial).toBeUndefined();
					expect(live.admittedBranch).toBeTrue();
				}
				const before = app.turns.length;
				app.controls.hide = room;
				const response = await update(live);
				expect(response.status).toBe(200);
				const saved = (await response.json()) as TaskDetailView;
				expect(saved.work?.source).toBeUndefined();
				expect(saved.description).toBe(task.description);
				expect(saved.progress).toBe(progress.text);
				expect(saved.version).toBe(live.version + 1);
				expect((await app.book.get(task.id))?.progress).toBe(progress.text);
				expect(app.turns).toHaveLength(before);
			});
		}
	});
}
