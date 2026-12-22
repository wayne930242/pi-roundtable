import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxToolCall,
	type JsonObject,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { PgAgentStore } from "../../agents/agent-store.ts";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { taskLedger } from "../../builtin/task-ledger.ts";
import {
	memoryProjection,
	summaryProjection,
} from "../../runtime/extensions/private-memory.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import {
	disposeRunnerHosts,
	offered,
	runnerHost,
} from "../../testing/fixtures/runner-host.ts";
import type { TaskLedgerView, TaskSummary } from "./ledger.ts";
import { standingFlow } from "./standing-requests.ts";

type Host = Awaited<ReturnType<typeof draftHost>>;
const hosts: Host[] = [];
async function boot(
	team: string = crypto.randomUUID(),
	options: Parameters<typeof draftHost>[1] = { campaigns: true },
) {
	const h = await draftHost(team, options);
	hosts.push(h);
	return h;
}
async function shutdown() {
	disposeRunnerHosts();
	for (const h of hosts.splice(0)) await h.stop();
}

const proposal = {
	reason: "PRIVATE_recurring checks %_A",
	suggestedSchedule: "PRIVATE_every Tuesday",
	futureWork: "PRIVATE_check sources and flag gaps",
};
const propose = { action: "proposeStanding", ...proposal };

async function prepare(h: Host, existing?: TaskSummary) {
	const task = await h.book.change(
		existing ??
			(await h.book.create({ assignee: "scout", title: "PRIVATE_brief" })),
		{ kind: "newSession" },
	);
	const id = task.sessions.at(-1)?.conversationId;
	if (!id) throw new Error("missing session");
	return { task, id };
}

async function pi(h: Host, id: string, calls: JsonObject[]) {
	const requests: TranscriptContext[] = [];
	const runtime = await runnerHost({
		agentTools: "full",
		sessionTools: h.host.context
			.sessions()
			.plan.tools.filter((tool) => tool.name === "tool:rt"),
		steps: [
			...calls.map((args) => (context: TranscriptContext) => {
				requests.push(context);
				return fauxAssistantMessage(fauxToolCall("rt", args), {
					stopReason: "toolUse",
				});
			}),
			(context) => {
				requests.push(context);
				return fauxAssistantMessage("done");
			},
		],
	});
	h.runtime.runTurn = (request) => runtime.runTurn(request);
	expect(await (await h.open(id)).run("PRIVATE_message")).toMatchObject({
		ok: true,
		text: "done",
	});
	const first = requests[0];
	const last = requests.at(-1);
	if (!first || !last) throw new Error("missing Pi request");
	expect(offered(first)).toContain("rt");
	const history = last.messages.filter(
		(entry) => entry.role === "assistant" || entry.role === "toolResult",
	);
	const shared = memoryProjection(history, { shared: true, reader: "other" });
	for (const projection of [shared ?? history, summaryProjection(history)])
		expect(JSON.stringify(projection)).not.toContain("PRIVATE_");
	return history.filter((message) => message.role === "toolResult");
}

const denied = { code: "denied" };
const transition = { code: "transition" };
const conflict = { code: "conflict" };
const invalid = { code: "invalid" };
const finish = { result: "checked", evidence: "row 7", unfinished: [] };
const ownerInput = (taskId: string, conversationId?: string) => ({
	taskId,
	conversationId,
	requestId: crypto.randomUUID(),
});
const page = { limit: 10 };

function coordinator(h: Host, name = "guide") {
	const home = agentRoomKey("app", name);
	return h.ledger.forTurn({
		speaker: h.speaker,
		channel: home,
		agent: { name, home, session: home },
	});
}

async function during<T>(
	h: Host,
	id: string,
	fn: (view: TaskLedgerView) => Promise<T>,
) {
	let result: { value: T } | { error: unknown } | undefined;
	h.runtime.during = async ({ agent, channel, speaker }) => {
		try {
			result = {
				value: await fn(h.ledger.forTurn({ agent, channel, speaker })),
			};
		} catch (error) {
			result = { error };
		}
	};
	try {
		const reply = await (await h.open(id)).run("PRIVATE_input");
		if (!result) throw new Error("missing dispatch");
		if ("error" in result) throw result.error;
		expect(reply.ok).toBe(true);
		return result.value;
	} finally {
		h.runtime.during = undefined;
	}
}

async function add(
	book: TaskLedgerView,
	conversationId: string,
	assignee = "scout",
) {
	const item = await book.createTodo?.({
		conversationId,
		assignee,
		title: "PRIVATE_item",
	});
	if (!item) throw new Error("missing todo");
	return item;
}

async function submit(h: Host, id: string) {
	const receipt = await during(h, id, async (view) =>
		view.proposeStanding?.(proposal),
	);
	if (!receipt) throw new Error("missing request");
	const request = await h.book.standingRequest?.(receipt.id);
	if (!request) throw new Error("missing record");
	return request;
}

test("standing request writes and chart follow the registered flow", () => {
	const chart = [
		"stateDiagram-v2",
		...standingFlow.map(
			({ from, to, event, allow }) =>
				`    ${from === "absent" ? "[*]" : from} --> ${to}: ${event} (${allow})`,
		),
		"",
	];
	expect(
		readFileSync(join(import.meta.dir, "standing-requests.mmd"), "utf8"),
	).toBe(chart.join("\n"));
	const root = join(import.meta.dir, "../../../..");
	const writers: string[] = [];
	const writes =
		/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?ledger_standing_(requests|reviews|decisions)\b/gi;
	for (const file of new Bun.Glob("{src,packages}/**/*.ts").scanSync({
		cwd: root,
	})) {
		if (file.endsWith(".test.ts") || file.includes("/node_modules/")) continue;
		const source = readFileSync(join(root, file), "utf8");
		for (const match of source.matchAll(writes)) {
			const fn = [
				...source.slice(0, match.index).matchAll(/function\s+(\w+)\(/g),
			].at(-1)?.[1];
			writers.push(`${file}:${fn}:${match[1]}`);
		}
	}
	// The development fixture stands in for the coordinator's own tool; it is not published.
	const fixture = "packages/web/scripts/fixture-talks.ts:review:reviews";
	expect(writers.filter((writer) => writer !== fixture)).toEqual(
		["requests", "reviews", "decisions"].map(
			(table) =>
				`src/core/modules/task-ledger/standing-requests.ts:applyStanding:${table}`,
		),
	);
});

describeDb("standing requests are not conversions", () => {
	afterEach(shutdown);

	test("real Pi rt accepts a private proposal for this campaign only, not a promotion or a new assignment", async () => {
		const h = await boot();
		const { task, id } = await prepare(h);
		const other = await prepare(h);
		await (await h.open(id)).run("start");
		const todo = await h.book.createTodo?.({
			conversationId: id,
			title: "PRIVATE_pending",
			assignee: "guide",
		});
		if (!todo) throw new Error("missing todo");
		const schedules = await h.sql`SELECT id FROM schedules ORDER BY id`;
		const results = await pi(h, id, [
			propose,
			propose,
			{ ...propose, conversationId: other.id },
			{ ...propose, taskId: other.task.id },
			{ ...propose, reason: " " },
			{ action: "proposeStanding", reason: "incomplete" },
			{ action: "approveStanding" },
		]);
		expect(results.map((r) => r.isError)).toEqual([
			false,
			false,
			true,
			true,
			true,
			true,
			true,
		]);
		const receipts = results.slice(0, 2).map((r) => {
			expect(r.details).toEqual({ privateTo: h.speaker.principalId });
			const part = r.content[0];
			if (part?.type !== "text") throw new Error("missing receipt");
			return JSON.parse(part.text);
		});
		expect(receipts[0]).toEqual({
			id: expect.any(String),
			taskId: task.id,
			conversationId: id,
		});
		expect(receipts[1]).toEqual(receipts[0]);
		const records = await coordinator(h).listStandingRequestsPage?.(page);
		expect(records).toEqual({
			requests: [
				{
					...receipts[0],
					...proposal,
					createdAt: expect.any(Date),
					agent: "scout",
					status: "pending",
					version: 1,
					decidedAt: null,
				},
			],
			more: false,
		});
		const marked = { ...task, standingPending: true as const };
		expect(await h.book.get(task.id)).toEqual(marked);
		expect(await h.book.get(other.task.id)).toEqual(other.task);
		expect(await h.book.list()).toHaveLength(2);
		expect(
			await h.book.listTodosPage?.({ conversationId: id, limit: 1 }),
		).toEqual({
			todos: [todo],
			more: false,
		});
		expect(await h.sql`SELECT id FROM schedules ORDER BY id`).toEqual(
			schedules,
		);
	}, 20_000);

	test("pending holds only its origin, even when another knight owns the last open todo; refusal releases it", async () => {
		const h = await boot();
		const a = await prepare(h);
		const b = await prepare(h, a.task);
		const pending = await submit(h, a.id);
		await (await h.open(b.id)).run("newer");
		const sibling = await add(h.book, b.id);
		const hidden = await add(h.book, a.id, "guide");
		await during(h, b.id, async (view) => {
			expect(await view.closeCampaign?.(finish)).toMatchObject(finish);
			await expect(view.proposeStanding?.(proposal)).rejects.toMatchObject(
				transition,
			);
		});
		await during(h, a.id, async (view) => {
			expect(
				await view.listTodosPage?.({ conversationId: a.id, ...page }),
			).toEqual({ todos: [], more: false });
			await expect(view.closeCampaign?.(finish)).rejects.toMatchObject(
				transition,
			);
			await expect(
				view.proposeStanding?.({ ...proposal, futureWork: "replace" }),
			).rejects.toMatchObject(conflict);
		});
		const cards = await h.book.statusCards();
		const before = h.runtime.turns.length;
		const refused = await h.book.dismissStanding?.(pending, "refuse");
		if (!refused) throw new Error("missing refusal");
		expect(refused).toEqual({
			...pending,
			status: "refused",
			version: 2,
			decidedAt: expect.any(Date),
		});
		expect(await h.book.dismissStanding?.(pending, "refuse")).toEqual(refused);
		await expect(
			h.book.dismissStanding?.(pending, "cancel"),
		).rejects.toMatchObject(conflict);
		expect(await h.book.get(a.task.id)).toEqual(b.task);
		expect(await h.book.todo?.(hidden.id)).toEqual(hidden);
		expect(await h.book.todo?.(sibling.id)).toEqual(sibling);
		expect(await h.book.closing?.(a.task.id, a.id)).toBeUndefined();
		expect(await h.book.statusCards()).toEqual(cards);
		expect(h.runtime.turns).toHaveLength(before);
		await during(h, a.id, async (view) => {
			expect((await view.proposeStanding?.(proposal))?.id).toBe(pending.id);
			expect(await view.closeCampaign?.(finish)).toMatchObject(finish);
		});
		expect(await h.book.listStandingRequestsPage?.(page)).toEqual({
			more: false,
			requests: [refused],
		});
	});

	test("two items, a proposal and a restart: progress and registration continue, and all done may close first", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const { task, id } = await prepare(h);
		await (await h.open(id)).run("start");
		const first = await add(h.book, id);
		const second = await add(h.book, id);
		const pending = await submit(h, id);
		await during(h, id, async (view) => {
			expect(await view.completeTodo?.(first, "row 1")).toMatchObject({
				result: "row 1",
			});
			await view.reportTodo?.(second, {
				status: "waiting",
				who: "Ada",
				what: "source",
			});
			await view.change(task, { kind: "progress", text: "one left" });
			await expect(view.closeCampaign?.(finish)).rejects.toMatchObject(
				transition,
			);
		});
		await shutdown();
		const next = await boot(team);
		expect(await next.book.standingRequest?.(pending.id)).toEqual(pending);
		expect(await next.book.get(task.id)).toMatchObject({
			progress: "one left",
		});
		await during(next, id, async (view) => {
			const waiting = await view.todo?.(second.id);
			if (!waiting) throw new Error("missing waiting item");
			expect(waiting.progress).toEqual({
				status: "waiting",
				who: "Ada",
				what: "source",
			});
			await expect(view.closeCampaign?.(finish)).rejects.toMatchObject(
				transition,
			);
			const extra = await add(view, id);
			await view.completeTodo?.(waiting, "row 2");
			await expect(view.closeCampaign?.(finish)).rejects.toMatchObject(
				transition,
			);
			const [completed, closing] = await Promise.allSettled([
				view.completeTodo?.(extra, "last row"),
				view.closeCampaign?.(finish),
			]);
			expect(completed.status).toBe("fulfilled");
			if (closing.status === "rejected")
				expect(closing.reason).toMatchObject(transition);
			const closed = await view.closeCampaign?.(finish);
			expect(closed).toMatchObject(finish);
			expect(await view.closeCampaign?.(finish)).toEqual(closed);
			await expect(add(view, id)).rejects.toMatchObject(transition);
		});
		expect(await next.book.standingRequest?.(pending.id)).toEqual(pending);
		expect(
			(
				await next.book.listTodosPage?.({
					conversationId: id,
					history: true,
					...page,
				})
			)?.todos.map((t) => t.result),
		).toEqual(["last row", "row 2", "row 1"]);
	});

	test("owner initiation has no implicit campaign, even for multiple outings, and cancellation never closes anything", async () => {
		const h = await boot();
		const a = await prepare(h);
		const b = await prepare(h, a.task);
		const other = await prepare(h);
		const input = ownerInput(a.task.id);
		const direct = ownerInput(a.task.id, a.id);
		await expect(h.book.requestStanding?.(direct)).rejects.toMatchObject(
			transition,
		);
		for (const id of [a.id, b.id, other.id]) {
			await (await h.open(id)).run("start");
			await add(h.book, id);
		}
		const turns = h.runtime.turns.length;
		await expect(
			h.book.requestStanding?.(ownerInput(a.task.id, other.id)),
		).rejects.toMatchObject(transition);
		const [one, retry] = await Promise.all([
			h.book.requestStanding?.(input),
			h.book.requestStanding?.(input),
		]);
		expect(one).toMatchObject({
			agent: null,
			conversationId: null,
			status: "pending",
			reason: null,
			taskId: a.task.id,
		});
		expect(retry).toEqual(one);
		await expect(
			h.book.requestStanding?.({ ...input, conversationId: b.id }),
		).rejects.toMatchObject(conflict);
		const origin = await h.book.requestStanding?.(direct);
		if (!origin) throw new Error("missing owner request");
		expect(origin).toMatchObject({
			agent: null,
			conversationId: a.id,
			status: "pending",
		});
		expect(h.runtime.turns).toHaveLength(turns);
		await during(h, b.id, async (view) => view.closeCampaign?.(finish));
		await during(h, a.id, async (view) => {
			const [held] = await Promise.allSettled([view.closeCampaign?.(finish)]);
			expect(held).toMatchObject({ status: "rejected", reason: transition });
		});
		const cancelled = await h.book.dismissStanding?.(origin, "cancel");
		expect(cancelled).toMatchObject({ status: "cancelled", version: 2 });
		expect(await h.book.requestStanding?.(direct)).toEqual(cancelled);
		expect(await h.book.closing?.(a.task.id, a.id)).toBeUndefined();
		expect(await h.book.get(a.task.id)).toEqual({
			...b.task,
			standingPending: true,
		});
		await during(h, a.id, async (view) => view.closeCampaign?.(finish));
	});

	test("one lock orders first proposal versus first closing, concurrent retries and conflicting owner tabs", async () => {
		const h = await boot();
		const { task, id } = await prepare(h);
		await during(h, id, async (view) => {
			await add(view, id);
			const results = await Promise.allSettled([
				view.proposeStanding?.(proposal),
				view.closeCampaign?.(finish),
			]);
			expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
			expect(
				results.find((r) => r.status === "rejected")?.reason,
			).toMatchObject(transition);
		});
		const requests = await h.book.listStandingRequestsPage?.(page);
		expect(requests?.requests).toHaveLength(
			(await h.book.closing?.(task.id, id)) ? 0 : 1,
		);
		const second = await prepare(h, task);
		const pending = await during(h, second.id, async (view) => {
			const [one, two] = await Promise.all([
				view.proposeStanding?.(proposal),
				view.proposeStanding?.(proposal),
			]);
			expect(one).toEqual(two);
			if (!one) throw new Error("missing proposal");
			return { id: one.id, version: 1 };
		});
		await expect(
			h.book.dismissStanding?.({ ...pending, version: 2 }, "cancel"),
		).rejects.toMatchObject(conflict);
		const attempts = await Promise.allSettled(
			(["refuse", "cancel", "refuse", "cancel"] as const).map((event) =>
				h.ledger.forOwner(h.speaker).dismissStanding?.(pending, event),
			),
		);
		const wins = attempts.filter((a) => a.status === "fulfilled");
		expect(wins).toHaveLength(2);
		expect(wins[0]?.value).toEqual(wins[1]?.value);
		expect(await h.book.standingRequest?.(pending.id)).toEqual(wins[0]?.value);
		for (const a of attempts)
			if (a.status === "rejected") expect(a.reason).toMatchObject(conflict);
	});

	test("only the owner acts; the coordinator reads but helpers, assigned workers and isolated item turns cannot browse", async () => {
		const h = await boot();
		const { id, task } = await prepare(h);
		const pending = await submit(h, id);
		const key = ownerInput(task.id);
		const guide = coordinator(h);
		expect(await guide.standingRequest?.(pending.id)).toEqual(pending);
		async function cannotManage(view: TaskLedgerView) {
			await expect(view.requestStanding?.(key)).rejects.toMatchObject(denied);
			await expect(
				view.dismissStanding?.(pending, "cancel"),
			).rejects.toMatchObject(denied);
		}
		async function cannotRead(view: TaskLedgerView) {
			await cannotManage(view);
			await expect(view.standingRequest?.(pending.id)).rejects.toMatchObject(
				denied,
			);
			await expect(view.listStandingRequestsPage?.(page)).rejects.toMatchObject(
				denied,
			);
		}
		await cannotManage(guide);
		await cannotRead(coordinator(h, "scout"));
		const { directory } = h.server;
		if (!(directory instanceof PgAgentStore))
			throw new Error("expected host store");
		await directory.createAgent({
			name: "helper",
			displayName: "Helper",
			prompt: "Assist.",
			parent: "guide",
		});
		await cannotRead(coordinator(h, "helper"));
		await during(h, id, cannotRead);
		for (const view of [h.book, guide, coordinator(h, "scout")])
			await expect(view.proposeStanding?.(proposal)).rejects.toMatchObject(
				denied,
			);
		const item = await add(h.book, id, "guide");
		let results: PromiseSettledResult<unknown>[] = [];
		h.runtime.during = async ({ agent, channel, speaker }) => {
			const view = h.ledger.forTurn({ agent, channel, speaker });
			results = await Promise.allSettled([
				view.proposeStanding?.(proposal),
				view.requestStanding?.(key),
				view.dismissStanding?.(pending, "refuse"),
				view.standingRequest?.(pending.id),
				view.listStandingRequestsPage?.(page),
			]);
		};
		expect(await h.book.startTodo?.(item, crypto.randomUUID())).toBe(
			"answered",
		);
		expect(results).toHaveLength(5);
		for (const result of results)
			expect(result).toMatchObject({ status: "rejected", reason: denied });
		expect(await h.book.standingRequest?.(pending.id)).toEqual(pending);
	});

	test("literal proposal search, late inserts, scope-bound cursors and a revoked linked identity", async () => {
		const h = await boot();
		const a = await prepare(h);
		const b = await prepare(h);
		const first = await submit(h, a.id);
		const second = await submit(h, b.id);
		const identity = {
			provider: "standing-test",
			subject: crypto.randomUUID(),
		};
		await h.sql`INSERT INTO principal_identities (provider,subject,principal_id,source) VALUES (${identity.provider},${identity.subject},${h.speaker.principalId},'config')`;
		const linked = h.ledger.forOwner({ ...h.speaker, identity });
		const filter = { limit: 1, query: "%_a" };
		const start = await linked.listStandingRequestsPage?.(filter);
		if (!start?.more) throw new Error("missing cursor");
		expect(start.requests).toEqual([second]);
		const next = { ...filter, cursor: start.cursor };
		const c = await prepare(h);
		await submit(h, c.id);
		const refused = await h.book.dismissStanding?.(first, "refuse");
		if (!refused) throw new Error("missing refusal");
		expect(await linked.listStandingRequestsPage?.(next)).toEqual({
			requests: [refused],
			more: false,
		});
		for (const other of [
			{ taskId: a.task.id },
			{ query: "" },
			{ limit: 101 },
			{ limit: 0 },
			{ cursor: "bad" },
		])
			await expect(
				linked.listStandingRequestsPage?.({ ...next, ...other }),
			).rejects.toMatchObject(invalid);
		for (const view of [h.book, coordinator(h)])
			await expect(view.listStandingRequestsPage?.(next)).rejects.toMatchObject(
				invalid,
			);
		for (const query of [
			"PRIVATE_input",
			"PRIVATE_brief",
			"_A%",
			"tueSDay",
			"flag gaps",
		]) {
			const hit = ["tueSDay", "flag gaps"].includes(query);
			expect(
				await coordinator(h).listStandingRequestsPage?.({
					...page,
					taskId: a.task.id,
					query,
				}),
			).toEqual({ requests: hit ? [refused] : [], more: false });
		}
		await h.sql`DELETE FROM principal_identities WHERE provider=${identity.provider} AND subject=${identity.subject}`;
		const revoked = await Promise.allSettled([
			linked.listStandingRequestsPage?.(next),
			linked.standingRequest?.(second.id),
			linked.dismissStanding?.(second, "refuse"),
			linked.requestStanding?.(ownerInput(b.task.id)),
		]);
		for (const attempt of revoked)
			expect(attempt).toMatchObject({ status: "rejected", reason: denied });
		expect(await h.book.standingRequest?.(second.id)).toEqual(second);
		await shutdown();
		const foreign = await boot();
		expect(await foreign.book.standingRequest?.(second.id)).toBeUndefined();
		expect(await foreign.book.listStandingRequestsPage?.(page)).toEqual({
			requests: [],
			more: false,
		});
		await expect(
			foreign.book.dismissStanding?.(second, "cancel"),
		).rejects.toMatchObject(denied);
	});

	test("migration reruns and a team move preserve both origins and decisions, never backfill or carry cursors", async () => {
		const from = crypto.randomUUID();
		const to = crypto.randomUUID();
		const legacy = await boot(from, { campaigns: false });
		const old = await prepare(legacy);
		await (await legacy.open(old.id)).run("legacy");
		await shutdown();
		const h = await boot(from);
		await during(h, old.id, async (view) => {
			await expect(view.proposeStanding?.(proposal)).rejects.toMatchObject(
				denied,
			);
		});
		const { id, task } = await prepare(h, old.task);
		const pending = await submit(h, id);
		await add(h.book, id);
		const direct = await h.book.requestStanding?.(ownerInput(task.id));
		if (!direct) throw new Error("missing request");
		const terminal = await h.book.dismissStanding?.(direct, "cancel");
		if (!terminal) throw new Error("missing cancellation");
		const migration = taskLedger().migrations?.find(
			(m) => m.name === "standing-requests",
		);
		if (!migration) throw new Error("missing migration");
		await migration.up(h.sql);
		await migration.up(h.sql);
		const cursor = (await h.book.listStandingRequestsPage?.({ limit: 1 }))
			?.cursor;
		expect(cursor).toBeDefined();
		await shutdown();
		for (const campaigns of [false, true]) {
			const moved = await boot(to, {
				principal: from,
				formerIds: [from],
				campaigns,
			});
			expect(await moved.book.listStandingRequestsPage?.(page)).toEqual({
				requests: [terminal, pending],
				more: false,
			});
			await expect(
				moved.book.listStandingRequestsPage?.({ limit: 1, cursor }),
			).rejects.toMatchObject(invalid);
			if (campaigns) {
				await during(moved, id, async (view) => {
					expect((await view.proposeStanding?.(proposal))?.id).toBe(pending.id);
					await expect(view.closeCampaign?.(finish)).rejects.toMatchObject(
						transition,
					);
				});
			} else {
				expect(moved.book.requestStanding).toBeUndefined();
				expect(moved.book.dismissStanding).toBeUndefined();
				expect(moved.book.proposeStanding).toBeUndefined();
			}
			await shutdown();
		}
	}, 30_000);
});
