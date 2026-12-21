import { expect, test } from "bun:test";
import { SQL } from "bun";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { describeDb, requireDatabase } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import { registeredTools, toolNamed } from "../../testing/run-tool.ts";
import { prepareDelivery } from "./inbox-delivery.ts";
import type { LedgerTask } from "./ledger.ts";

function boot(team = crypto.randomUUID(), fixedEntry = true, campaigns = true) {
	return draftHost(team, {
		campaigns,
		extraAgents: [
			{
				name: "scribe",
				displayName: "Editor",
				prompt: "Edit manuscripts.",
				fixedEntry,
			},
		],
	});
}

const invalid = { code: "invalid" };
const conflict = { code: "conflict" };
const request = () => ({
	requestId: crypto.randomUUID(),
	veto: () => false,
	recheck: async () => {},
});
function need<T>(value: T | undefined) {
	if (!value) throw new Error("missing fixture");
	return value;
}

describeDb("fixed entries on a mixed host", () => {
	test("no new assignments, including alternate task, todo and standing writes", async () => {
		const h = await boot();
		try {
			const task = await h.book.create({ assignee: "scout" });
			const request = await h.book.requestStanding?.({
				taskId: task.id,
				requestId: crypto.randomUUID(),
			});
			if (!request) throw new Error("missing request");
			for (const assignee of ["guide", "scribe"]) {
				await expect(h.book.create({ assignee })).rejects.toMatchObject(
					invalid,
				);
				await expect(
					h.book.change(task, { kind: "assign", agent: assignee }),
				).rejects.toMatchObject(invalid);
				await expect(
					h.book.confirmStanding?.({
						id: request.id,
						version: request.version,
						taskId: task.id,
						taskVersion: task.version,
						source: null,
						document: "Weekly",
						assignee,
						schedules: [{ kind: "weekly", weekdays: ["mon"], time: "10:00" }],
					}),
				).rejects.toMatchObject(invalid);
			}
			expect(await h.book.standingRequest?.(request.id)).toMatchObject({
				status: "pending",
			});
			const linked = await h.book.change(task, { kind: "newSession" });
			const conversationId = linked.sessions[0]?.conversationId;
			if (!conversationId) throw new Error("missing session");
			expect((await (await h.open(conversationId)).run("Start")).ok).toBe(true);
			const todo = await h.book.createTodo?.({
				conversationId,
				title: "Item",
				assignee: "scout",
			});
			if (!todo) throw new Error("missing todo");
			for (const assignee of ["guide", "scribe"]) {
				await expect(
					h.book.createTodo?.({ conversationId, title: "Item", assignee }),
				).rejects.toMatchObject(invalid);
				await expect(h.book.assignTodo?.(todo, assignee)).rejects.toMatchObject(
					invalid,
				);
			}
		} finally {
			await h.stop();
		}
	});

	test("task_todo start distinguishes a fixed entry from a stale version only on the authorized board", async () => {
		const team = crypto.randomUUID();
		const legacy = await boot(team, false);
		async function seed() {
			const task = await legacy.book.change(
				await legacy.book.create({ assignee: "scout" }),
				{ kind: "newSession" },
			);
			const { conversationId } = need(task.sessions[0]);
			await (await legacy.open(conversationId)).run("Begin");
			const item = need(
				await legacy.book.createTodo?.({
					conversationId,
					title: "Item",
					assignee: "scribe",
				}),
			);
			return { taskId: task.id, conversationId, item };
		}
		const { taskId, conversationId, item } = await seed().finally(() =>
			legacy.stop(),
		);
		const h = await boot(team);
		try {
			const home = agentRoomKey("app", "guide");
			const context = h.host.sessionContext({
				session: home,
				home,
				name: "guide",
			});
			context.speaker = () => h.speaker;
			context.byMessage = () => true;
			const extension = h.host.context
				.sessions()
				.plan.tools.find((t) => t.name === "tool:task_todo");
			const tool = toolNamed(
				await registeredTools(extension?.snapshot().factory(context)),
				"task_todo",
			);
			const start = {
				action: "start",
				taskId,
				conversationId,
				id: item.id,
				version: item.version,
				requestId: crypto.randomUUID(),
			};
			const run = (overrides: Partial<typeof start>) =>
				tool.execute(crypto.randomUUID(), { ...start, ...overrides });
			const refusal = (text: string) => ({
				isError: true,
				content: [{ type: "text", text }],
				details: { privateTo: h.speaker.principalId },
			});
			const unavailable = refusal("This task is not available here.");
			expect(await run({ taskId: crypto.randomUUID() })).toMatchObject(
				unavailable,
			);
			expect(await run({ id: crypto.randomUUID() })).toMatchObject(unavailable);
			const stale = refusal(
				"The task changed. Read it again and use the current version.",
			);
			expect(await run({ version: item.version + 1 })).toMatchObject(stale);
			expect(await run({})).toMatchObject(
				refusal(
					"The assignee is now a fixed entry. Reassign this todo to an eligible knight before starting it.",
				),
			);
			await expect(
				h.book.startTodo?.(item, start.requestId),
			).rejects.toMatchObject(conflict);
			const assigned = need(await h.book.assignTodo?.(item, "scout"));
			expect(h.runtime.turns).toHaveLength(0);
			expect(await run({})).toMatchObject(stale);
			expect((await run({ version: assigned.version })).isError).not.toBe(true);
			expect(h.runtime.turns.map((turn) => turn.agent?.name)).toEqual([
				"scout",
			]);
		} finally {
			await h.stop();
		}
	});

	test("the coordinator cannot suggest a fixed entry in a standing review", async () => {
		const h = await boot();
		try {
			const home = agentRoomKey("app", "guide");
			const context = h.host.sessionContext({
				session: home,
				home,
				name: "guide",
			});
			context.speaker = () => h.speaker;
			context.byMessage = () => true;
			const name = "task_standing_review";
			const extension = h.host.context
				.sessions()
				.plan.tools.find((t) => t.name === `tool:${name}`);
			const review = toolNamed(
				await registeredTools(extension?.snapshot().factory(context)),
				name,
			);
			const task = await h.book.create();
			const request = await h.book.requestStanding?.({
				taskId: task.id,
				requestId: crypto.randomUUID(),
			});
			if (!request) throw new Error("missing request");
			const propose = (assignee: string) =>
				review.execute("review", {
					action: "review",
					taskId: task.id,
					taskVersion: task.version,
					id: request.id,
					version: request.version,
					document: "Check reports",
					duplicateCheck: "No duplicate",
					assignee,
				});
			for (const name of ["guide", "scribe"])
				expect((await propose(name)).isError).toBe(true);
			expect((await propose("scout")).isError).not.toBe(true);
		} finally {
			await h.stop();
		}
	});

	test("opt-in does not rewrite or revoke an existing assignment or its history", async () => {
		const team = crypto.randomUUID();
		const legacy = await boot(team, false);
		let linked: LedgerTask;
		try {
			linked = await legacy.book.change(
				await legacy.book.create({ assignee: "scribe" }),
				{ kind: "newSession" },
			);
			const chat = await legacy.open(need(linked.sessions[0]).conversationId);
			expect((await chat.run("Begin")).ok).toBe(true);
		} finally {
			await legacy.stop();
		}
		const mixed = await boot(team);
		try {
			expect(await mixed.book.get(linked.id)).toEqual(linked);
			const link = linked.sessions[0];
			if (!link) throw new Error("missing session");
			expect(await mixed.book.resolveSession(link.conversationId)).toEqual(
				link,
			);
			await expect(
				mixed.book.change(linked, { kind: "assign", agent: "scribe" }),
			).rejects.toMatchObject(invalid);
			await expect(
				mixed.book.change(linked, { kind: "newSession" }),
			).rejects.toMatchObject(conflict);
			let refused: unknown;
			mixed.runtime.during = async ({ agent, channel, speaker }) => {
				const worker = mixed.ledger.forTurn({ agent, channel, speaker });
				refused = await worker
					.createTodo?.({
						conversationId: link.conversationId,
						title: "Self",
						assignee: "scribe",
					})
					.catch((error: unknown) => error);
			};
			expect(
				(await (await mixed.open(link.conversationId)).run("Continue")).ok,
			).toBe(true);
			expect(refused).toMatchObject(invalid);

			const current = await mixed.open(link.conversationId);
			const key = crypto.randomUUID();
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			mixed.runtime.during = () => {
				entered.resolve();
				return release.promise;
			};
			mixed.runtime.stop = (channel) => channel === current.channel;
			const running = current.run("Continue again", undefined, undefined, key);
			try {
				await entered.promise;
				const denied = await mixed.book
					.change(linked, { kind: "newSession" })
					.catch((error: unknown) => error);
				expect(denied).toMatchObject(conflict);
				expect(await current.stopRequest?.(crypto.randomUUID())).toBe(false);
				expect(await current.stopRequest?.(key)).toBe(true);
			} finally {
				release.resolve();
				await running;
			}
			expect(await running).toMatchObject({ stopped: true });
			expect(await mixed.book.statusCards()).toMatchObject([
				{ conversationId: link.conversationId, status: "stopped" },
			]);
		} finally {
			await mixed.stop();
		}
	});

	for (const campaigns of [true, false])
		test(`only actual dispatch permits continuing a retained link (campaigns=${campaigns})`, async () => {
			const team = crypto.randomUUID();
			const legacy = await boot(team, false, campaigns);
			async function seed() {
				let task = await legacy.book.create({ assignee: "scribe" });
				async function prepare() {
					task = await legacy.book.change(task, { kind: "newSession" });
					return need(task.sessions.at(-1)).conversationId;
				}
				const started = await prepare();
				expect((await (await legacy.open(started)).run("First")).ok).toBe(true);
				// Older non-campaign hosts saved the reply without a dispatch revision.
				if (!campaigns)
					await legacy.sql`UPDATE ledger_turn_requests SET progress_after=NULL WHERE conversation_id=${started}`;
				const stopped = await prepare();
				const chat = await legacy.open(stopped);
				const key = crypto.randomUUID();
				const stop = async () => {
					if (
						(await legacy.book.statusCards()).some(
							(card) => card.conversationId === stopped,
						)
					)
						await chat.stopRequest?.(key);
				};
				expect(
					await chat.run("Not dispatched", stop, () => false, key),
				).toMatchObject({ stopped: true });
				expect((await legacy.book.history(stopped))?.messages).toHaveLength(1);
				expect(legacy.runtime.turns).toHaveLength(1);
				const interrupted = await prepare();
				legacy.runtime.stopNext = true;
				expect(
					await (await legacy.open(interrupted)).run("Dispatched"),
				).toMatchObject({ stopped: true });
				expect((await legacy.book.history(interrupted))?.messages).toHaveLength(
					1,
				);
				expect(legacy.runtime.turns).toHaveLength(2);
				const empty = await prepare();
				return { task, started, stopped, empty, interrupted };
			}
			const prior = await seed().finally(() => legacy.stop());
			const h = await boot(team, true, campaigns);
			try {
				const { task, started, stopped, empty, interrupted } = prior;
				for (const id of [empty, stopped]) {
					const chat = await h.open(id);
					const before = await h.book.history(id);
					await expect(chat.run("First message")).rejects.toMatchObject(
						conflict,
					);
					await expect(chat.handoff("Start")).rejects.toMatchObject(conflict);
					await expect(h.book.startRun(id)).rejects.toMatchObject(conflict);
					expect(await h.book.history(id)).toEqual(before);
					expect(await h.book.campaign?.(id)).toBeUndefined();
				}
				expect(
					await h.sql`SELECT 1 FROM ledger_turn_requests WHERE conversation_id=${empty}`,
				).toHaveLength(0);
				expect(h.runtime.turns).toHaveLength(0);
				expect((await (await h.open(started)).run("Continue")).ok).toBe(true);
				expect((await (await h.open(interrupted)).run("Finish")).ok).toBe(true);
				const edited = await h.book.change(task, {
					kind: "edit",
					title: "Revised",
					description: "",
				});
				const next = await h.book.change(edited, {
					kind: "assign",
					agent: "scout",
				});
				expect(next.sessions).toEqual(task.sessions);
				expect(h.runtime.turns).toHaveLength(2);
				expect(await h.book.resolveSession(started)).toBeUndefined();
				const linked = await h.book.change(next, { kind: "newSession" });
				const chat = await h.open(need(linked.sessions.at(-1)).conversationId);
				expect((await chat.run("New first message")).ok).toBe(true);
				expect(h.runtime.turns.map((turn) => turn.agent?.name)).toEqual([
					"scribe",
					"scribe",
					"scout",
				]);
			} finally {
				await h.stop();
			}
		});

	for (const campaigns of [true, false])
		test(`a pinned receipt waits quietly for reassignment only on a never-dispatched link (campaigns=${campaigns})`, async () => {
			const team = crypto.randomUUID();
			const legacy = await boot(team, false, campaigns);
			const guard = (taskId: string) => ({
				taskId,
				checkSession: async () => true,
				veto: () => false,
			});
			async function pin(started: boolean) {
				const task = await legacy.book.change(
					await legacy.book.create({ assignee: "scribe" }),
					{ kind: "newSession" },
				);
				const { conversationId } = need(task.sessions[0]);
				if (started)
					expect(
						(await (await legacy.open(conversationId)).run("Begin")).ok,
					).toBe(true);
				const hooks = need(legacy.book.webhooks?.(guard(task.id)));
				const { webhook } = await hooks.create({ name: "Build" });
				return { task, conversationId, hook: webhook.id };
			}
			async function seed() {
				const bare = await legacy.book.create({ assignee: "scribe" });
				return { bare, prepared: await pin(false), started: await pin(true) };
			}
			const { bare, prepared, started } = await seed().finally(() =>
				legacy.stop(),
			);
			// Restore the exact durable state between preparation and reservation,
			// without letting the previous host's scanner spend either receipt.
			await using pool = new SQL(requireDatabase());
			for (const { hook, conversationId } of [prepared, started])
				await pool`INSERT INTO ledger_task_inbox(hook_id,payload,preferred) VALUES (${hook},'Build ready',${conversationId})`;
			const h = await boot(team, true, campaigns);
			try {
				const target = { team, owner: team, taskId: prepared.task.id };
				const scan = () => h.sql.begin((tx) => prepareDelivery(tx, h, target));
				const hooks = need(h.book.webhooks?.(guard(target.taskId)));
				for (let i = 0; i < 2; i++) expect(await scan()).toBeUndefined();
				expect((await hooks.list()).unread).toBe(1);
				expect(await h.book.get(target.taskId)).toEqual(prepared.task);
				const waitForTurn = async (taskId: string) => {
					const until = Date.now() + 6000;
					const turn = () =>
						h.runtime.turns.find((t) => t.agent?.task?.taskId === taskId);
					while (!turn() && Date.now() < until) await Bun.sleep(20);
					return need(turn());
				};
				expect(
					(await waitForTurn(started.task.id)).agent?.task?.conversationId,
				).toBe(started.conversationId);
				const assign = { kind: "assign", agent: "scout" } as const;
				await h.book.change(bare, assign);
				await h.book.change(prepared.task, assign);
				const received = await waitForTurn(target.taskId);
				expect(received.agent?.name).toBe("scout");
				expect(received.text).toContain("Build ready");
				expect((await hooks.list()).unread).toBe(0);
				expect(await scan()).toBeUndefined();
				expect((await h.book.get(bare.id))?.sessions).toHaveLength(0);
			} finally {
				await h.stop();
			}
			expect(h.runtime.turns.map((turn) => turn.agent?.name)).toEqual([
				"scribe",
				"scout",
			]);
		}, 20_000);

	test("a closed campaign still accepts follow-ups, never another dispatch from its old assignment", async () => {
		const team = crypto.randomUUID();
		const legacy = await boot(team, false);
		async function seed() {
			const task = await legacy.book.create({
				work: {},
				assignee: "scribe",
				description: "First",
			});
			legacy.runtime.during = async ({ agent, channel, speaker }) => {
				await legacy.ledger
					.forTurn({ agent, channel, speaker })
					.closeCampaign?.({
						result: "Closed",
						evidence: "Table",
						unfinished: [],
					});
			};
			const { session } = await legacy.book.startDraft(task, request());
			return {
				task: need(await legacy.book.get(task.id)),
				from: session.conversationId,
				closing: need(
					await legacy.book.closing?.(task.id, session.conversationId),
				),
			};
		}
		const { task, from, closing } = await seed().finally(() => legacy.stop());
		const h = await boot(team);
		try {
			const { book } = h;
			await expect(
				book.startNextCampaign?.(task, request()),
			).rejects.toMatchObject(conflict);
			await expect(
				book.startCampaign?.(task, { ...request(), from, text: "Run again" }),
			).rejects.toMatchObject(conflict);
			expect(await book.get(task.id)).toEqual(task);
			expect(h.runtime.turns).toHaveLength(0);
			expect(
				await (await h.open(from)).followup?.(
					"Which table?",
					async () => {},
					() => false,
					crypto.randomUUID(),
				),
			).toMatchObject({ ok: true });
			const changed = await book.change(task, {
				kind: "assign",
				agent: "scout",
				handoff: "Check again",
			});
			await expect(
				book.startCampaign?.(changed, {
					...request(),
					from,
					text: "Old source",
				}),
			).rejects.toMatchObject(conflict);
			expect(h.runtime.turns).toHaveLength(1);
			const linked = await book.change(changed, { kind: "newSession" });
			const id = need(linked.sessions.at(-1)).conversationId;
			expect((await (await h.open(id)).handoff(changed.handoff)).ok).toBe(true);
			expect(await book.campaign?.(id)).toMatchObject({
				agent: "scout",
				opening: { text: "Check again" },
			});
			expect(await book.closing?.(task.id, from)).toEqual(closing);
			expect((await book.get(task.id))?.work?.initial).toEqual(
				task.work?.initial,
			);
		} finally {
			await h.stop();
		}
	});
});
