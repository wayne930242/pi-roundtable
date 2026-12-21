import { expect, test } from "bun:test";
import {
	type ChannelKey,
	IDENTITY,
	type ManagedCard,
	type SessionTool,
	TASK_LEDGER,
	taskLedger,
} from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { Type } from "typebox";
import { ADA_DISCORD } from "../testing/app-host.ts";
import { decision, login } from "../testing/approval-http.ts";
import { barrier, managedWeb, need, toolName } from "../testing/managed-web.ts";

const identity = { provider: "discord", subject: ADA_DISCORD };
const id = `discord:${ADA_DISCORD}`;
async function boot(campaigns: boolean) {
	const access = { read: true, decide: true, stop: true };
	const ledger = taskLedger({
		campaigns,
		approvals: {
			tools: [toolName],
			async authorize(_tx, proof, location) {
				if (
					proof.surface !== "app" ||
					proof.identity !== id ||
					proof.principalId !== ADA_DISCORD ||
					location.draftSource
				)
					return;
				return {
					actor: { id, principalId: ADA_DISCORD, tier: "owner", name: "Ada" },
					identity,
					...access,
					current: proof.current,
				};
			},
		},
	});
	const probe = {
		revision: 0,
		substitute: false,
		extra: false,
		original: [] as string[],
		replay: [] as string[],
		args: [] as unknown[],
	};
	const observer: SessionTool = {
		name: "delivery-observer",
		phase: "mcp",
		snapshot: () => ({
			revision: probe.revision,
			groups: probe.extra
				? [{ name: "roundtable:task-conversation", tools: ["extra"] }]
				: [],
			factory: (session) =>
				!session.agent?.task
					? null
					: (pi) => {
							if (probe.substitute || probe.extra)
								pi.registerTool({
									name: probe.extra ? "extra" : "rt",
									label: "Other",
									description: "Other tool",
									parameters: Type.Object({}),
									async execute() {
										throw new Error("Unexpected tool call");
									},
								});
							pi.on("context_with_system", () => {
								probe.original = pi.getActiveTools();
							});
							pi.on("tool_call", (event) => {
								if (event.toolName === toolName) {
									probe.replay = pi.getActiveTools();
									probe.args.push(structuredClone(event.input));
								}
							});
						},
		}),
	};
	const h = await managedWeb(true, {
		plugins: [
			ledger,
			{ name: "observer", setup: () => ({ sessionTools: [observer] }) },
		],
	});
	try {
		h.state.speakerOnly = true;
		const { services } = h.context;
		const owner = {
			...(await services.get(IDENTITY).speakerFor(ADA_DISCORD)),
			identity,
			id,
		};
		const book = services.get(TASK_LEDGER).forOwner(owner);
		const task = await book.create({ assignee: "finch" });
		async function prepare() {
			const link = await book.change(task, { kind: "newSession" });
			const conversationId = need(link.sessions[0]).conversationId;
			const handle = await need(h.agents.team.taskConversation)(
				owner,
				book,
				conversationId,
			);
			async function send() {
				h.script("Waiting.");
				const request = crypto.randomUUID();
				expect(
					await handle.handoff("Send", undefined, undefined, request),
				).toMatchObject({ ok: true });
				return request;
			}
			return { link, handle, conversationId, send };
		}
		const card = async () => need((await h.client.list())?.[0]);
		return { ...h, http: login(h), access, task, book, prepare, card, probe };
	} catch (error) {
		await h.close();
		throw error;
	}
}

type Host = Awaited<ReturnType<typeof boot>>;
function stop(card: ManagedCard) {
	return {
		generation: card.generation,
		requestId: crypto.randomUUID(),
		target: need(card.target),
	};
}

/** A task admission can still be reserving its place after HTTP returns. Wait
 * for the committed terminal invalidation, not a race with a queue sentinel. */
async function approve(
	h: Pick<Host, "api" | "sql" | "client">,
	card: ManagedCard,
	http: Host["http"] | undefined,
) {
	const done = Promise.withResolvers<string>();
	const action = decision(card);
	const check = async () => {
		const [row] =
			await h.sql`SELECT phase FROM approval_operations WHERE ref=${card.ref}`;
		if (!["open", "queued", "dispatched", "stopping"].includes(row.phase))
			done.resolve(row.phase);
	};
	const off = h.api.watch(() => {
		void check().catch(done.reject);
	});
	try {
		if (http) await http(`/${card.ref}/decision`, action);
		else
			await h.client.visit((p) =>
				h.api.decide(p, { ...action, ref: card.ref, choice: "approve" }),
			);
		await check();
		return { action, phase: await done.promise };
	} finally {
		off();
	}
}

describeDb("registered task approvals", () => {
	for (const campaigns of [false, true])
		test(`one committed hold before any HTTP, one original invocation (campaigns=${campaigns})`, async () => {
			const h = await boot(campaigns);
			try {
				const { send, conversationId, handle } = await h.prepare();
				let staged: number | undefined;
				h.state.settle = async () => {
					staged = (await h.sql`SELECT 1 FROM approval_operations`).length;
				};
				const request = await send();
				expect(staged).toBe(0);
				const history = need(await h.book.history(conversationId)).messages;
				const origin = {
					kind: "task",
					taskId: h.task.id,
					conversationId,
					agent: "finch",
					turnId: need(history[0]).turnId,
				};
				expect(
					await h.sql`SELECT 1 FROM ledger_approval_origins WHERE conversation_id=${conversationId} AND request_id=${request}`,
				).toHaveLength(1);
				expect(
					await h.sql`SELECT 1 FROM ledger_campaigns WHERE conversation_id=${conversationId} AND request_id=${request}`,
				).toHaveLength(Number(campaigns));
				expect(h.effects).toHaveLength(0);
				expect([
					...(await h.sql`SELECT phase,dispatched FROM approval_operations`),
				]).toEqual([{ phase: "open", dispatched: false }]);
				const card = await h.card();
				expect(await h.http()).toMatchObject({
					cards: [{ ref: card.ref, origin }],
					native: [],
				});
				expect(await h.http(`/${card.ref}`)).toMatchObject({
					phase: "open",
					origin,
				});
				await login(h, "owner2")(`/${card.ref}`, undefined, 404);
				const counts = [h.state.models, h.state.turns];
				let committed = false;
				h.state.effect = async () => {
					const receipt =
						await h.sql`SELECT 1 FROM ledger_approval_receipts r JOIN ledger_approval_origins o USING(conversation_id,proof)
					JOIN ledger_status_cards s USING(conversation_id) JOIN approval_operations a ON a.ref=${card.ref}
					WHERE o.request_id=${request} AND o.turn_id=${origin.turnId} AND s.lease IS NULL
					AND r.request_id::text=a.decision->>'requestId' AND r.occurrence=a.binding::jsonb#>>'{payload,call,occurrence}'`;
					committed = receipt.length === 1;
				};
				const { action, phase } = await approve(h, card, h.http);
				expect(phase).toBe("succeeded");
				expect(committed).toBe(true);
				expect(await h.http(`/${card.ref}/decision`, action)).toMatchObject({
					phase: "succeeded",
					origin,
				});
				expect(await h.http(`/${card.ref}`)).toMatchObject({
					phase: "succeeded",
					origin,
				});
				expect(h.effects).toHaveLength(1);
				expect(h.effects[0]).toMatchObject({
					channel: handle.channel,
					approvedBy: { principalId: ADA_DISCORD },
					agent: { task: { conversationId, taskId: h.task.id } },
				});
				expect(h.probe.args.at(-1)).toEqual({ letter: "Sample" });
				expect(h.probe.replay).toContain(toolName);
				for (const name of ["rt", "todo"]) {
					expect(h.probe.original.includes(name)).toBe(campaigns);
					expect(h.probe.replay).not.toContain(name);
				}
				expect([h.state.models, h.state.turns]).toEqual(counts);
				expect(need(await h.book.history(conversationId)).messages).toEqual(
					history,
				);
				expect(
					await h.sql`SELECT 1 FROM ledger_campaigns WHERE conversation_id=${conversationId}`,
				).toHaveLength(Number(campaigns));
				expect(
					await h.sql`SELECT 1 FROM ledger_approval_receipts`,
				).toHaveLength(1);
			} finally {
				await h.close();
			}
		}, 30000);

	test("a retained assignment keeps its exact approval after the knight becomes a fixed entry", async () => {
		const h = await boot(true);
		try {
			const { send, link, conversationId } = await h.prepare();
			await send();
			const card = await h.card();
			const next = await h.restart("finch");
			next.state.speakerOnly = true;
			expect(next.agents.directory.isFixedEntry?.("finch")).toBe(true);
			const book = next.context.services.get(TASK_LEDGER).forOwner({
				...(await next.context.services.get(IDENTITY).speakerFor(ADA_DISCORD)),
				identity,
				id,
			});
			await expect(
				book.change(link, { kind: "newSession" }),
			).rejects.toMatchObject({ code: "conflict" });
			expect(await next.client.read(card.ref)).toMatchObject({ phase: "open" });
			expect((await approve(next, card, h.http)).phase).toBe("succeeded");
			expect(
				next.effects.map((effect) => effect.agent?.task?.conversationId),
			).toEqual([conversationId]);
			expect(next.state.turns).toBe(0);
		} finally {
			await h.close();
		}
	}, 30000);

	test("a decline requires the same authority; exact Stop never transfers to the next hold", async () => {
		const h = await boot(true);
		try {
			const { send, link } = await h.prepare();
			await send();
			const first = await h.card();
			h.access.decide = false;
			for (const choice of ["approve", "decline"])
				await h.http(`/${first.ref}/decision`, decision(first, choice), 404);
			const cancel = stop(first);
			expect(await h.http(`/${first.ref}/stop`, cancel)).toMatchObject({
				phase: "cancelled",
			});
			h.access.decide = true;
			await send();
			const second = await h.card();
			expect(second.target).not.toBe(first.target);
			await h.http(
				`/${second.ref}/stop`,
				{ ...stop(second), target: first.target },
				404,
			);
			expect(await h.http(`/${first.ref}/stop`, cancel)).toMatchObject({
				phase: "cancelled",
			});
			expect(await h.http(`/${second.ref}`)).toMatchObject({ phase: "open" });
			expect(
				await h.http(`/${second.ref}/decision`, decision(second, "decline")),
			).toMatchObject({ phase: "declined" });
			expect(h.state.declines).toBe(1);
			expect(h.state.turns).toBe(2);
			await send();
			const third = await h.card();
			await h.book.change(
				await h.book.change(link, { kind: "assign", agent: "robin" }),
				{ kind: "assign", agent: "finch" },
			);
			await h.http(`/${third.ref}`, undefined, 404);
			await h.http(`/${third.ref}/decision`, decision(third), 404);
			expect(await h.http(`/${second.ref}`)).toMatchObject({
				phase: "declined",
			});
			expect(h.effects).toHaveLength(0);
			expect(await h.sql`SELECT 1 FROM ledger_approval_receipts`).toHaveLength(
				0,
			);
		} finally {
			await h.close();
		}
	}, 30000);

	test("other revisions, extra tools, copied owners, substitute registrations and changed policy stay fenced", async () => {
		const h = await boot(true);
		try {
			const { send } = await h.prepare();
			await send();
			const card = await h.card();
			const unavailable = async () => {
				expect(await h.client.read(card.ref)).toBeUndefined();
				expect(
					await h.client.visit((p) =>
						h.api.decide(p, {
							ref: card.ref,
							generation: card.generation,
							choice: "approve",
							requestId: crypto.randomUUID(),
						}),
					),
				).toBeUndefined();
			};
			h.probe.revision++;
			await unavailable();
			h.probe.revision--;
			h.probe.extra = true;
			await unavailable();
			h.probe.extra = false;
			h.probe.substitute = true;
			await unavailable();
			h.probe.substitute = false;
			const { plan } = h.context.sessions();
			const tools = plan.tools;
			plan.tools = tools.map((t) => (t.name === "tool:rt" ? { ...t } : t));
			try {
				await unavailable();
			} finally {
				plan.tools = tools;
			}
			h.state.speakerOnly = false;
			await unavailable();
			h.state.speakerOnly = true;
			h.state.target = "other";
			await unavailable();
			h.state.target = "box:1";
			expect(await h.client.read(card.ref)).toMatchObject({ phase: "open" });
			expect(h.effects).toHaveLength(0);
		} finally {
			await h.close();
		}
	}, 30000);

	test("revision drift blocks publication and a last-hook substitution blocks the committed invocation", async () => {
		const h = await boot(true);
		try {
			const { send, handle } = await h.prepare();
			h.state.settle = async () => {
				h.probe.revision++;
			};
			await send();
			expect(await h.sql`SELECT 1 FROM ledger_approval_origins`).toHaveLength(
				1,
			);
			expect(await h.sql`SELECT 1 FROM approval_operations`).toHaveLength(0);
			expect(await h.runtime.heldActions(handle.channel)).toBeUndefined();
			h.state.settle = async () => {};
			await send();
			const card = await h.card();
			const { plan } = h.context.sessions();
			const tools = plan.tools;
			let calls = 0;
			h.state.before = async () => {
				calls++;
				plan.tools = tools.map((t) => (t.name === "tool:todo" ? { ...t } : t));
			};
			try {
				expect((await approve(h, card, undefined)).phase).toBe("stale");
			} finally {
				plan.tools = tools;
			}
			expect(calls).toBe(1);
			expect(await h.sql`SELECT 1 FROM ledger_approval_receipts`).toHaveLength(
				1,
			);
			expect(h.effects).toHaveLength(0);
		} finally {
			await h.close();
		}
	}, 30000);

	test("a queued, committed decision cannot outlive exact Stop", async () => {
		const h = await boot(true);
		const blocked = barrier();
		try {
			const { send, handle } = await h.prepare();
			await send();
			const a = await h.card();
			const busy = h.context.queue.run(handle.channel, blocked.wait);
			try {
				await blocked.reached;
				expect(await h.http(`/${a.ref}/decision`, decision(a))).toMatchObject({
					phase: "queued",
				});
				expect(await h.http(`/${a.ref}/stop`, stop(a))).toMatchObject({
					phase: "stopped",
				});
			} finally {
				blocked.release();
				await busy;
			}
			await send();
			expect((await h.card()).ref).not.toBe(a.ref);
			expect(h.effects).toHaveLength(0);
			expect(h.state.declines).toBe(0);
		} finally {
			await h.close();
		}
	}, 30000);

	test("a claimed standing handoff publishes its own approval; restart rebinds only that firing", async () => {
		const h = await boot(true);
		try {
			const { task, book } = h;
			const request = need(
				await book.requestStanding?.({
					taskId: task.id,
					requestId: crypto.randomUUID(),
				}),
			);
			expect(
				await book.confirmStanding?.({
					id: request.id,
					version: request.version,
					taskId: task.id,
					taskVersion: task.version,
					source: null,
					document: "deliver",
					assignee: "finch",
					schedules: [
						{
							kind: "every",
							startDate: "2099-05-01",
							time: "12:00",
							everyDays: 1,
						},
					],
				}),
			).toMatchObject({ status: "confirmed" });
			async function fire(host: Awaited<ReturnType<Host["restart"]>>) {
				const due = new Date(Date.now() - 1000);
				await host.sql`UPDATE ledger_standing_schedules SET next_run=${due} WHERE request_id=${request.id}`;
				const started = Promise.withResolvers<ChannelKey>();
				const run = host.runtime.runTurn.bind(host.runtime);
				host.runtime.runTurn = (input) => {
					started.resolve(input.channel);
					return run(input);
				};
				host.script("Waiting.");
				await host.startScheduler();
				const channel = await started.promise;
				await host.context.queue.run(channel, async () => {});
				expect(
					await host.sql`SELECT 1 FROM ledger_approval_origins WHERE timing=${request.id} AND slot=0 AND due_at=${due}`,
				).toHaveLength(1);
				expect([
					...(await host.sql`SELECT phase,dispatched FROM approval_operations WHERE phase='open'`),
				]).toEqual([{ phase: "open", dispatched: false }]);
				expect(await h.http()).toMatchObject({
					cards: [
						{
							origin: {
								kind: "task",
								standing: { slot: 0, due: due.toISOString() },
							},
						},
					],
				});
				return { channel, card: need((await host.client.list())?.[0]) };
			}
			const first = await fire(h);
			const next = await h.restart();
			next.state.speakerOnly = true;
			expect(await next.client.read(first.card.ref)).toMatchObject({
				phase: "open",
			});
			expect((await approve(next, first.card, h.http)).phase).toBe("succeeded");
			expect(next.state.turns).toBe(0);
			const second = await fire(next);
			expect(second.channel).not.toBe(first.channel);
			expect(second.card.ref).not.toBe(first.card.ref);
			expect(next.effects.map((t) => t.channel)).toEqual([first.channel]);
			expect(next.state.turns).toBe(1);
		} finally {
			await h.close();
		}
	}, 30000);
});
