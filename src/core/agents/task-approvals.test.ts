import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { TransactionSQL } from "bun";
import { TASK_LEDGER, taskLedger } from "../builtin/task-ledger.ts";
import type { TurnRequest } from "../domain/ports.ts";
import { taskChannel } from "../domain/task-channel.ts";
import { bindTaskHistory, taskHistoryWriter } from "../domain/task-history.ts";
import { messages } from "../i18n/index.ts";
import { standingSchedules } from "../modules/schedules/standing.ts";
import { defineTool } from "../plugin-api/define.ts";
import type {
	ManagedAdmission,
	ManagedCard,
} from "../plugin-api/managed-approvals.ts";
import { AGENTS, IDENTITY } from "../plugin-api/services.ts";
import { describeDb } from "../testing/database.ts";
import {
	ada,
	commitReplies,
	managedFixture,
	press,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";
import { appRooms } from "../testing/prompt-capture-rooms.ts";
import { testHost } from "../testing/test-host.ts";

describeDb("opted-in task approvals", () => {
	const fixture = managedFixture(undefined, true);
	let shutdown: (() => Promise<void>) | undefined;
	afterEach(async () => {
		await shutdown?.();
		shutdown = undefined;
	});
	async function boot(campaigns = true, optIn = true) {
		const f = await fixture(true, false, true);
		const api = f.service(),
			runtime = f.runtime();
		const register = api.register.bind(api);
		api.register = (source) =>
			register({
				...source,
				async check(tx, call, event) {
					await f.state.check(event, tx);
					return source.check(tx, call, event);
				},
			});
		const team = crypto.randomUUID();
		const login = { provider: "desk", subject: "8" };
		f.state.named = async () => [ada.principalId];
		const turns: TurnRequest[] = [];
		const run = runtime.runTurn.bind(runtime);
		runtime.runTurn = async (request) => {
			turns.push(request);
			return run(request);
		};
		const approvals = {
			tools: [f.spec.name],
			async authorize(_tx: TransactionSQL, admission: ManagedAdmission) {
				const actor = f.state.logins.get(admission);
				if (!actor || !f.state.allowed) return;
				return {
					actor,
					identity: login,
					read: true,
					decide: f.state.canDecide,
					stop: f.state.canStop,
					current: () => f.state.valid,
				};
			},
		};
		const host = await testHost({
			discord: false,
			config: {
				database: { url: f.url },
				team: { id: team },
				access: {
					owners: [
						{
							name: "Ada",
							principal: ada.principalId,
							identities: [ada.identity],
						},
					],
				},
				coordinator: "guide",
				agents: ["guide", "infra"].map((name) => ({
					name,
					displayName: name,
					prompt: "Check.",
				})),
			},
			runtime,
			plugins: [
				taskLedger({ campaigns, ...(optIn && { approvals }) }),
				appRooms,
				{
					name: "bundle",
					setup: () => ({ tools: [defineTool(f.spec)] }),
				},
			],
		});
		shutdown = host.stop;
		const { services, queue } = host.context;
		const server = services.get(AGENTS);
		const ledger = services.get(TASK_LEDGER);
		const speaker = {
			...(await services.get(IDENTITY).speakerFor(ada.principalId)),
			id: ada.identity,
			identity: login,
		};
		const deadline = Date.now() + 3000;
		while (!server.directory.agent("infra") && Date.now() < deadline)
			await Bun.sleep(10);
		const open = required(server.team.taskConversation);
		const book = ledger.forOwner(speaker);
		const script = (count = 1) =>
			f.core.setResponses([
				fauxAssistantMessage(
					Array.from({ length: count }, () =>
						fauxToolCall(f.spec.name, { items: ["a", "b"] }),
					),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("Waiting."),
			]);
		const list = () => api.list(ada);
		async function prepare() {
			const task = await book.change(await book.create({ assignee: "infra" }), {
				kind: "newSession",
			});
			const id = required(task.sessions[0]).conversationId;
			const handle = await open(speaker, book, id);
			const history = async () => required(await book.history(id)).messages;
			const status = async () =>
				(await book.statusCards()).find((c) => c.conversationId === id)?.status;
			const issue = async (count = 1) => {
				script(count);
				expect(await handle.handoff("go")).toMatchObject({ ok: true });
				expect(turns.at(-1)?.approvalOrigin).toBeDefined();
				const cards = await list();
				expect(cards).toHaveLength(count);
				return required(cards[0]);
			};
			async function revoke(reason: string) {
				const sql = host.context.database();
				if (reason === "assignment")
					return book.change(
						await book.change(task, { kind: "assign", agent: "guide" }),
						{ kind: "assign", agent: "infra" },
					);
				if (reason === "archive") return book.change(task, { kind: "archive" });
				if (reason === "revision")
					return book.change(task, {
						kind: "edit",
						title: "different",
						description: "different",
					});
				if (reason === "owner")
					return sql`DELETE FROM principal_roles WHERE principal_id=${ada.principalId} AND role='owner'`;
				if (reason === "login")
					return sql`DELETE FROM principal_identities WHERE principal_id=${ada.principalId}`;
				if (reason === "close")
					return sql`INSERT INTO ledger_campaign_closings (conversation_id,result,evidence,unfinished) VALUES (${id},'done','file','[]')`;
				throw new Error(reason);
			}
			return { task, id, handle, issue, history, status, revoke };
		}
		const wait = async (card: ManagedCard, phases: string[]) => {
			const limit = Date.now() + 3000;
			for (;;) {
				const [row] =
					await f.sql`SELECT phase FROM approval_operations WHERE ref=${card.ref}`;
				if (phases.includes(row.phase) || Date.now() > limit) return row.phase;
				await Bun.sleep(10);
			}
		};
		return {
			...f,
			api,
			runtime,
			ledger,
			team,
			serviceSql: f.sql,
			sql: host.context.database(),
			book,
			turns,
			prepare,
			script,
			queue,
			list,
			wait,
		};
	}

	test("only a committed assistant reply and settled lease can publish; one exact decision and receipt, no new messages or model", async () => {
		const h = await boot();
		const write = required(taskHistoryWriter(h.book));
		const observations: number[] = [];
		bindTaskHistory(h.book, async (input) => {
			const commit = await write(input);
			return async (...args) => {
				observations.push((await h.list()).length);
				await commit(...args);
				observations.push((await h.list()).length);
			};
		});
		const { task, id, handle, history, status } = await h.prepare();
		const request = crypto.randomUUID();
		h.script(2);
		expect(
			await handle.run("deliver", undefined, undefined, request),
		).toMatchObject({ ok: true });
		const cards = await h.list();
		expect(cards).toHaveLength(2);
		expect(observations).toEqual([0, 0]);
		const a = required(cards[0]),
			b = required(cards[1]);
		const original = await history();
		expect(await status()).toBe("waiting");
		expect(await h.runtime.heldActions(handle.channel)).toBeUndefined();
		expect(await h.ledger.approval?.(ada, a)).toMatchObject({
			team: h.team,
			owner: ada.principalId,
			taskId: task.id,
			conversationId: id,
			assignmentVersion: task.assignmentVersion,
			turnId: original[0]?.turnId,
			card: { ref: a.ref },
		});
		const decision = press(a);
		const before = [h.state.models, h.state.judgments];
		await Promise.all([
			h.api.decide(ada, decision),
			h.api.decide(ada, press(a)),
		]);
		expect(await h.wait(a, ["succeeded"])).toBe("succeeded");
		expect(h.effects).toHaveLength(1);
		expect(h.effects[0]?.turn).toMatchObject({
			channel: handle.channel,
			speaker: { id: ada.identity },
			approvedBy: { speakerId: ada.identity, principalId: ada.principalId },
			agent: { task: { taskId: task.id, conversationId: id } },
		});
		expect(await status()).toBe("waiting");
		expect((await h.api.decide(ada, press(b, "decline")))?.phase).toBe(
			"declined",
		);
		expect(h.state.declines).toBe(1);
		expect((await h.ledger.approval?.(ada, a))?.card.phase).toBe("succeeded");
		expect((await h.ledger.approval?.(ada, b))?.card.phase).toBe("declined");
		expect(await status()).toBe("idle");
		expect(await history()).toEqual(original);
		expect(h.turns).toHaveLength(1);
		expect([h.state.models, h.state.judgments]).toEqual(before);
		expect(
			await h.sql`SELECT 1 FROM ledger_approval_receipts WHERE conversation_id=${id}`,
		).toHaveLength(1);
		expect(
			await h.sql`SELECT 1 FROM ledger_campaigns WHERE conversation_id=${id} AND request_id=${request}`,
		).toHaveLength(1);
	});

	test("opt-out keeps legacy holds", async () => {
		const h = await boot(false, false);
		const { handle } = await h.prepare();
		h.script();
		expect(await handle.handoff("go")).toMatchObject({ ok: true });
		expect(h.turns[0]?.approvalOrigin).toBeUndefined();
		expect(await h.runtime.heldActions(handle.channel)).toBeDefined();
		expect(await h.list()).toEqual([]);
	});
	test("an issued owner's login and independent read, decision and Stop are required", async () => {
		const h = await boot();
		const { issue } = await h.prepare();
		const card = await issue();
		for (const actor of [sam, Object.freeze({ ...ada })]) {
			expect(await h.api.read(actor, card.ref)).toBeUndefined();
			expect(await h.ledger.approval?.(actor, card)).toBeUndefined();
			expect(await h.api.stop(actor, stop(card))).toBeUndefined();
		}
		h.state.canStop = false;
		expect((await h.api.read(ada, card.ref))?.target).toBeUndefined();
		expect(await h.api.stop(ada, stop(card))).toBeUndefined();
		h.state.canStop = true;
		h.state.canDecide = false;
		expect(await h.api.decide(ada, press(card))).toBeUndefined();
		expect(await h.api.control(ada, card)).toEqual({
			target: required(card.target),
		});
		h.state.allowed = false;
		expect(await h.api.control(ada, card)).toBeUndefined();
		expect(h.effects).toHaveLength(0);
	});
	const reasons = [
		"assignment",
		"archive",
		"revision",
		"owner",
		"login",
		"close",
	];
	for (const reason of reasons) {
		test(`${reason} revokes the original operation, not just its listing`, async () => {
			const h = await boot();
			const { issue, id, status, revoke } = await h.prepare();
			const card = await issue();
			await revoke(reason);
			expect(await h.api.read(ada, card.ref)).toBeUndefined();
			expect(await h.api.decide(ada, press(card))).toBeUndefined();
			expect(await h.api.stop(ada, stop(card))).toBeUndefined();
			expect(await h.ledger.approval?.(ada, card)).toBeUndefined();
			if (reason === "revision" || reason === "close")
				expect(await status()).toBe("idle");
			expect(
				await h.sql`SELECT 1 FROM ledger_approval_receipts WHERE conversation_id=${id}`,
			).toHaveLength(0);
			expect(h.effects).toHaveLength(0);
		});
	}
	test("knight progress during the turn, after publication, in the queue and after success preserves the same operation", async () => {
		const h = await boot(false);
		const { task, handle } = await h.prepare();
		let revision = task;
		async function report() {
			const { speaker, agent, channel } = required(h.turns.at(-1));
			revision = await h.ledger
				.forTurn({ speaker: required(speaker), agent, channel })
				.change(revision, { kind: "progress", text: "report" });
		}
		h.core.setResponses([
			fauxAssistantMessage(fauxToolCall(h.spec.name, { items: ["a", "b"] }), {
				stopReason: "toolUse",
			}),
			async () => {
				await report();
				return fauxAssistantMessage("Waiting.");
			},
		]);
		expect(await handle.handoff("go")).toMatchObject({
			ok: true,
			text: "Waiting.",
		});
		const card = required((await h.list())[0]),
			decision = press(card);
		await report();
		expect((await h.api.read(ada, card.ref))?.phase).toBe("open");
		const resume = Promise.withResolvers<void>();
		const busy = h.queue.run(handle.channel, () => resume.promise);
		try {
			await h.api.decide(ada, decision);
			expect(await reserved(h, decision.requestId)).toBe(true);
			await report();
		} finally {
			resume.resolve();
			await busy;
		}
		expect(await h.wait(card, ["succeeded"])).toBe("succeeded");
		await report();
		expect((await h.ledger.approval?.(ada, card))?.card.phase).toBe(
			"succeeded",
		);
		expect(h.effects).toHaveLength(1);
	});
	for (const change of reasons)
		test(`Stop and receipt after ${change} during effect`, async () => {
			const h = await boot();
			const { issue, revoke } = await h.prepare();
			const card = await issue();
			const ready = Promise.withResolvers<void>(),
				done = Promise.withResolvers<void>();
			h.state.effect = async () => {
				ready.resolve();
				await done.promise;
			};
			await h.api.decide(ada, press(card));
			const revoked = change === "login" || change === "owner";
			try {
				await ready.promise;
				await revoke(change);
				expect((await h.api.control(ada, card))?.target).toBe(
					revoked ? undefined : card.target,
				);
				expect(!!(await h.api.stop(ada, stop(card)))).toBe(!revoked);
				expect(h.effects[0]?.turn.signal?.aborted).toBe(!revoked);
			} finally {
				done.resolve();
			}
			const terminal = await h.wait(card, [
				"succeeded",
				"stopped",
				"unknown",
				"failed",
			]);
			expect((await h.ledger.approval?.(ada, card))?.card.phase).toBe(
				revoked ? undefined : terminal,
			);
			expect(h.effects).toHaveLength(1);
		});
	test("failed history or a lost final lease discards all staged calls", async () => {
		const h = await boot();
		const write = required(taskHistoryWriter(h.book));
		bindTaskHistory(h.book, async (input) => {
			const commit = await write(input);
			return async (...args) => {
				await h.book.startRun(input.session.conversationId);
				return commit(...args);
			};
		});
		const { handle, history } = await h.prepare();
		h.script();
		await expect(handle.run("deliver")).rejects.toThrow();
		expect(h.turns[0]?.approvalOrigin).toBeDefined();
		expect((await history()).map((m) => m.role)).toEqual(["user"]);
		expect(await h.list()).toEqual([]);
		expect(await h.runtime.hasHeldActions(handle.channel)).toBe(false);
	});
	test("lost publication acknowledgement reports uncertainty without dropping or replaying committed siblings", async () => {
		const h = await boot();
		const { handle, history } = await h.prepare();
		let attempts = 0;
		using replies = commitReplies(h.serviceSql);
		h.state.check = async (event, tx) => {
			if (event.kind === "publish")
				replies.replies.set(tx, async () => {
					attempts++;
					throw new Error("lost publication reply");
				});
		};
		h.script(2);
		const answer = await handle.run("deliver");
		expect(answer).toMatchObject({
			ok: true,
			text: expect.stringContaining(messages().approvalPublicationUnknown),
		});
		expect(attempts).toBe(1);
		expect(await h.list()).toHaveLength(2);
		expect(await history()).toHaveLength(2);
	});
	for (const campaigns of [false, true]) {
		test(`decision admission must see COMMIT before any effect (campaigns ${campaigns})`, async () => {
			const h = await boot(campaigns);
			const { issue, id, history } = await h.prepare();
			const card = await issue();
			const before = await history();
			const decision = press(card);
			const entered = Promise.withResolvers<void>(),
				resume = Promise.withResolvers<void>();
			using commits = commitReplies(h.sql);
			const begin = h.sql.begin;
			h.sql.begin = new Proxy(begin, {
				apply(start, context, [work]) {
					return Reflect.apply(start, context, [
						async (tx: TransactionSQL) => {
							const value = await work(tx);
							const [row] =
								await tx`SELECT 1 FROM ledger_approval_receipts WHERE request_id=${decision.requestId} AND xmin=pg_current_xact_id()::xid`;
							if (row)
								commits.replies.set(tx, async () => {
									entered.resolve();
									await resume.promise;
									throw new Error("lost dispatch commit");
								});
							return value;
						},
					]);
				},
			});
			try {
				await h.api.decide(ada, decision);
				await entered.promise;
				expect(h.effects).toHaveLength(0);
			} finally {
				resume.resolve();
			}
			expect(await h.wait(card, ["stale"])).toBe("stale");
			expect(h.effects).toHaveLength(0);
			expect(await history()).toEqual(before);
			expect(
				await h.sql`SELECT 1 FROM ledger_campaigns WHERE conversation_id=${id}`,
			).toHaveLength(Number(campaigns));
		});
	}
	async function reserved(
		h: Awaited<ReturnType<typeof boot>>,
		request: string,
	) {
		const deadline = Date.now() + 3000;
		for (;;) {
			const [row] =
				await h.sql`SELECT pending FROM ledger_turn_requests WHERE request_id=${request}`;
			if (row || Date.now() >= deadline) return row?.pending;
			await Bun.sleep(10);
		}
	}
	test("a revoked surface grant cannot commit a ledger dispatch receipt after queue admission", async () => {
		const h = await boot();
		const { issue, handle } = await h.prepare();
		const card = await issue(),
			decision = press(card);
		const resume = Promise.withResolvers<void>();
		const busy = h.queue.run(handle.channel, () => resume.promise);
		try {
			await h.api.decide(ada, decision);
			expect(await reserved(h, decision.requestId)).toBe(true);
			h.state.canDecide = false;
		} finally {
			resume.resolve();
			await busy;
		}
		expect(await h.wait(card, ["stale"])).toBe("stale");
		expect(h.effects).toHaveLength(0);
		expect(
			await h.sql`SELECT 1 FROM ledger_approval_receipts WHERE request_id=${decision.requestId}`,
		).toHaveLength(0);
	});
	test("a queued Stop cannot abort the busy task or spend a reissued sibling", async () => {
		const h = await boot();
		const { issue, handle } = await h.prepare();
		const a = await issue();
		const resume = Promise.withResolvers<void>();
		const busy = h.queue.run(handle.channel, () => resume.promise);
		const decision = press(a);
		try {
			await h.api.decide(ada, decision);
			expect(await reserved(h, decision.requestId)).toBe(true);
			expect((await h.api.stop(ada, stop(a)))?.phase).toBe("stopped");
			expect(await handle.stopRequest?.(null)).toBe(false);
		} finally {
			resume.resolve();
			await busy;
		}
		const b = required(await h.api.reissue(ada, a));
		expect(await handle.stopRequest?.(decision.requestId)).toBe(false);
		expect(b.target).not.toBe(a.target);
		await h.api.stop(ada, stop(a));
		await h.api.decide(ada, press(a));
		await h.api.decide(ada, press(b));
		expect(await h.wait(b, ["succeeded"])).toBe("succeeded");
		expect(h.effects).toHaveLength(1);
		expect(await reserved(h, decision.requestId)).toBe(false);
	});
	test("Stop before reservation prevents queue admission; a delayed Stop cannot cancel the next task turn", async () => {
		const h = await boot();
		const { issue, id, handle } = await h.prepare();
		const card = await issue();
		const ready = Promise.withResolvers<void>(),
			resume = Promise.withResolvers<void>();
		const begin = h.sql.begin;
		let held = false;
		h.sql.begin = new Proxy(begin, {
			apply(start, context, args) {
				if (held) return Reflect.apply(start, context, args);
				held = true;
				ready.resolve();
				return resume.promise.then(() => Reflect.apply(start, context, args));
			},
		});
		const decision = press(card);
		try {
			await h.api.decide(ada, decision);
			await ready.promise;
			expect((await h.api.stop(ada, stop(card)))?.phase).toBe("stopped");
		} finally {
			resume.resolve();
		}
		const live = Promise.withResolvers<void>(),
			finish = Promise.withResolvers<void>();
		h.core.setResponses([
			async () => {
				live.resolve();
				await finish.promise;
				return fauxAssistantMessage("Next reply.");
			},
		]);
		const next = handle.run("next");
		try {
			await live.promise;
			expect((await h.api.stop(ada, stop(card)))?.phase).toBe("stopped");
			expect(await handle.stopRequest?.(decision.requestId)).toBe(false);
		} finally {
			finish.resolve();
		}
		expect(await next).toMatchObject({ ok: true, text: "Next reply." });
		expect(
			await h.sql`SELECT 1 FROM ledger_turn_requests WHERE conversation_id=${id} AND request_id=${decision.requestId}`,
		).toHaveLength(0);
		expect(h.effects).toHaveLength(0);
	});
	test("Stop during execution aborts only the approved call; no reissue after dispatch", async () => {
		const h = await boot();
		const { issue } = await h.prepare();
		const a = await issue(2);
		const started = Promise.withResolvers<void>(),
			done = Promise.withResolvers<void>();
		h.state.effect = async () => {
			started.resolve();
			await done.promise;
		};
		await h.api.decide(ada, press(a));
		try {
			await started.promise;
			expect(h.effects[0]?.turn.signal?.aborted).toBe(false);
			const stopped = await h.api.stop(ada, stop(a));
			expect(stopped?.decision?.choice).toBe("approve");
			expect(h.effects[0]?.turn.signal?.aborted).toBe(true);
		} finally {
			done.resolve();
		}
		expect(await h.wait(a, ["stopped", "succeeded"])).not.toBe("stopping");
		expect(await h.api.reissue(ada, a)).toBeUndefined();
		const b = required((await h.list())[0]);
		await h.api.decide(ada, press(b));
		expect(await h.wait(b, ["succeeded"])).toBe("succeeded");
		expect(h.effects).toHaveLength(2);
	});
	test("revocation on the queue prevents a once-authorized operation from running", async () => {
		const h = await boot();
		const { issue, handle, task } = await h.prepare();
		const card = await issue();
		const resume = Promise.withResolvers<void>();
		const busy = h.queue.run(handle.channel, () => resume.promise);
		try {
			await h.api.decide(ada, press(card));
			await h.book.change(task, { kind: "assign", agent: "guide" });
		} finally {
			resume.resolve();
			await busy;
		}
		expect(await h.wait(card, ["stale"])).toBe("stale");
		expect(h.effects).toHaveLength(0);
	});
	test("a standing grant is not an approval; the next firing gets its own exact card and a pause prevents spend", async () => {
		const h = await boot();
		const task = await h.book.create({ assignee: "infra" });
		const request = required(
			await h.book.requestStanding?.({
				taskId: task.id,
				requestId: crypto.randomUUID(),
			}),
		);
		await h.book.confirmStanding?.({
			id: request.id,
			version: request.version,
			taskId: task.id,
			taskVersion: task.version,
			source: null,
			document: "deliver",
			assignee: "infra",
			schedules: [
				{ kind: "every", startDate: "2099-05-01", time: "12:00", everyDays: 1 },
			],
		});
		const fire = async () => {
			const row = required(
				(
					await required(standingSchedules(h.ledger))(new Date("2099-06-01"))
				)[0],
			);
			const dispatch = required(
				await row.claim(new Date(row.nextRun.getTime() + 86400000)),
			);
			h.script();
			await dispatch(() => false);
			expect(h.turns.at(-1)).toMatchObject({
				provenance: "handoff",
				unattended: true,
			});
			const card = required((await h.list()).at(-1));
			const id = required(h.turns.at(-1)?.agent?.task?.conversationId);
			expect(await h.ledger.approval?.(ada, card)).toMatchObject({
				conversationId: id,
				standing: { slot: 0, due: row.nextRun },
			});
			return { card, id };
		};
		const a = await fire();
		await h.api.decide(ada, press(a.card));
		expect(await h.wait(a.card, ["succeeded"])).toBe("succeeded");
		const b = await fire();
		expect(b.card.ref).not.toBe(a.card.ref);
		expect(b.id).not.toBe(a.id);
		expect(h.effects.map((e) => e.turn.channel)).toEqual([taskChannel(a.id)]);
		const c = await fire();
		expect(await h.list()).toHaveLength(2);
		await h.api.decide(ada, press(c.card));
		expect(await h.wait(c.card, ["succeeded"])).toBe("succeeded");
		expect(h.effects[1]?.turn.channel).toBe(taskChannel(c.id));
		expect((await h.api.read(ada, b.card.ref))?.phase).toBe("open");
		await h.book.changeStandingSchedule?.(task.id, 0, "pause");
		expect(await h.api.decide(ada, press(b.card))).toBeUndefined();
		expect(h.effects).toHaveLength(2);
	});
});
