import { afterEach, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	fauxToolCall,
	type JsonObject,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { AgentServerTeam } from "../../agents/agent-team.ts";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { NO_ATTACHMENTS } from "../../domain/attachment.ts";
import { isLedgerTool } from "../../domain/task-tool-names.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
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
import { registeredTools, toolNamed } from "../../testing/run-tool.ts";
import { ledgerService } from "./service.ts";
import { ledgerTools } from "./session-tools.ts";

const name = "task_todo";
const home = agentRoomKey("app", "guide");
type Host = Awaited<ReturnType<typeof draftHost>>;
const hosts: Host[] = [];
async function boot(campaigns = true) {
	const h = await draftHost(crypto.randomUUID(), { campaigns });
	hosts.push(h);
	return h;
}
async function shutdown() {
	disposeRunnerHosts();
	for (const h of hosts.splice(0)) await h.stop();
}
async function seed(h: Host) {
	const task = await h.book.change(
		await h.book.create({ title: "HIDDEN_TASK", assignee: "scout" }),
		{ kind: "newSession" },
	);
	const conversationId = task.sessions[0]?.conversationId;
	if (!conversationId) throw new Error("no campaign");
	await (await h.open(conversationId)).run("HIDDEN_MAIN");
	const item = await h.book.createTodo?.({
		conversationId,
		title: "PRIVATE_SOURCE",
		assignee: "scout",
	});
	if (!item) throw new Error("no todo");
	const board = { taskId: task.id, conversationId };
	const target = { ...board, id: item.id, version: item.version };
	const start = { ...target, action: "start", requestId: crypto.randomUUID() };
	return { board, start, target, item, task };
}
function extension(h: Host) {
	return h.host.context
		.sessions()
		.plan.tools.find((t) => t.name === `tool:${name}`);
}
async function room(h: Host, entry = extension(h)) {
	const context = h.host.sessionContext({ session: home, home, name: "guide" });
	context.byMessage = () => true;
	context.speaker = () => h.speaker;
	const tool = toolNamed(
		await registeredTools(entry?.snapshot().factory(context)),
		name,
	);
	const run = (args: JsonObject, signal?: AbortSignal) =>
		tool.execute(crypto.randomUUID(), args, signal);
	return { context, run };
}
function results(input: TranscriptContext) {
	return input.messages.filter((m) => m.role === "toolResult");
}
function value(input: TranscriptContext, index: number) {
	const result = results(input).at(index);
	const part = result?.content[0];
	if (result?.isError || part?.type !== "text")
		throw new Error(`missing receipt ${index}: ${JSON.stringify(result)}`);
	return JSON.parse(part.text);
}
function privateHistory(history: ContextWithSystemEvent["messages"]) {
	for (const projected of [
		memoryProjection(history, { shared: true, reader: "someone-else" }) ??
			history,
		summaryProjection(history),
	])
		expect(JSON.stringify(projected)).not.toContain("PRIVATE_");
}

describeDb("coordinator task_todo", () => {
	afterEach(shutdown);
	test("real Pi selection, paging, no implicit wake, exact one-item start and private receipts", async () => {
		const h = await boot();
		const { board, item, task } = await seed(h);
		const team = h.server.team;
		if (!(team instanceof AgentServerTeam)) throw new Error("no team");
		const before = h.runtime.turns.length;
		const sessionTools = h.host.context
			.sessions()
			.plan.tools.filter((t) => /^tool:(rt|todo|task_.*)$/.test(t.name));
		const recipient: TranscriptContext[] = [];
		const worker = await runnerHost({
			agentTools: "full",
			sessionTools,
			steps: [
				(input) => {
					recipient.push(input);
					return fauxAssistantMessage("HIDDEN_WORKER_REPLY");
				},
			],
		});
		const list = { ...board, action: "list", limit: 1, query: "private_" };
		const create = {
			...board,
			action: "create",
			title: "PRIVATE_NEW",
			assignee: "guide",
			dependsOn: [item.id],
		};
		const key = crypto.randomUUID();
		const start = (input: TranscriptContext) => ({
			...board,
			action: "start",
			id: value(input, 0).id,
			version: 2,
			requestId: key,
		});
		const calls: (JsonObject | ((input: TranscriptContext) => JsonObject))[] = [
			create,
			list,
			(input) => ({ ...list, cursor: value(input, 1).cursor }),
			(input) => ({
				...board,
				action: "assign",
				id: value(input, 0).id,
				version: 1,
				assignee: "scout",
			}),
			(input) => ({ ...board, action: "get", id: value(input, 0).id }),
			(input) => ({ ...start(input), version: 1 }),
			start,
			start,
			{ ...board, action: "list", title: "PRIVATE_WRONG" },
			{
				...board,
				action: "complete",
				id: item.id,
				version: 1,
				result: "PRIVATE_FORGED",
			},
		];
		const turns: TranscriptContext[] = [];
		const pi = await runnerHost({
			agentTools: "full",
			sessionTools,
			steps: [
				...calls.map((call) => (input: TranscriptContext) => {
					turns.push(input);
					const args = typeof call === "function" ? call(input) : call;
					return fauxAssistantMessage(fauxToolCall(name, args), {
						stopReason: "toolUse",
					});
				}),
				(input) => {
					turns.push(input);
					return fauxAssistantMessage("done");
				},
			],
		});
		const wakes: number[] = [];
		h.runtime.during = async (request) => {
			if (request.channel === home) return pi.runTurn(request);
			wakes.push(turns.length);
			return worker.runTurn(request);
		};
		await team.answerOwner(home, h.speaker, "check", "check", NO_ATTACHMENTS);
		const first = turns[0],
			last = turns.at(-1);
		if (!first || !last) throw new Error("no Pi input");
		expect(offered(first)).toContain(name);
		expect(offered(first)).not.toContain("todo");
		expect(turns).toHaveLength(calls.length + 1);
		expect(results(last).map((r) => r.isError)).toEqual([
			false,
			false,
			false,
			false,
			false,
			true,
			false,
			true,
			true,
			true,
		]);
		const created = value(last, 0);
		expect(created).toMatchObject({
			title: create.title,
			assignee: "guide",
			version: 1,
			dependencies: [{ id: item.id, satisfied: false }],
		});
		expect(value(last, 1)).toMatchObject({ todos: [created], more: true });
		expect(value(last, 2)).toMatchObject({
			todos: [{ id: item.id }],
			more: false,
		});
		expect(value(last, 3)).toMatchObject({
			id: created.id,
			assignee: "scout",
			version: 2,
		});
		expect(value(last, 4)).toEqual(value(last, 3));
		expect(value(last, 6)).toEqual({
			id: created.id,
			version: 2,
			requestId: key,
			status: "answered",
		});
		expect(wakes).toEqual([7]);
		expect(h.runtime.turns).toHaveLength(before + 2);
		const [isolated] = recipient;
		if (!isolated) throw new Error("no isolated call");
		expect(offered(isolated)).toEqual(["todo"]);
		expect(JSON.stringify(isolated)).toContain(create.title);
		expect(JSON.stringify(isolated)).not.toMatch(/HIDDEN_|PRIVATE_SOURCE/);
		expect(JSON.stringify(isolated)).not.toContain(board.conversationId);
		for (const result of results(last).slice(0, 9))
			expect(result.details).toEqual({ privateTo: h.speaker.principalId });
		expect(JSON.stringify(results(last))).not.toMatch(
			/HIDDEN_|createdBy|commentCount|assignments|PRIVATE_WRONG/,
		);
		privateHistory(
			last.messages.filter(
				(m) => m.role === "assistant" || m.role === "toolResult",
			),
		);
		expect(await h.book.todo?.(created.id)).toMatchObject({
			result: null,
			assignee: "scout",
		});
		expect(await h.book.get(task.id)).toEqual(task);
	}, 20_000);

	test("a cached registration cannot confer direct speech, role, login, room or generation", async () => {
		const h = await boot();
		const { board, start, target, item } = await seed(h);
		const { context, run } = await room(h);
		const read = { ...board, action: "list" };
		const assign = { ...target, action: "assign", assignee: "guide" };
		const before = h.runtime.turns.length;
		async function deny() {
			for (const action of [read, assign, start]) {
				const result = await run(action);
				expect(result.isError).toBe(true);
				expect(JSON.stringify(result)).not.toContain(item.title);
			}
		}
		expect((await run(read)).content[0]?.text).toContain(item.title);
		context.byMessage = () => false;
		await deny();
		context.byMessage = () => true;
		context.provenance = () => "handoff";
		await deny();
		context.provenance = () => undefined;
		for (const speaker of [
			{ ...h.speaker, tier: "admin" as const },
			{ ...h.speaker, principalId: SYSTEM_PRINCIPAL },
			{ ...h.speaker, principalId: crypto.randomUUID() },
		]) {
			context.speaker = () => speaker;
			await deny();
		}
		const other = crypto.randomUUID();
		await h.sql`INSERT INTO principals (id, display_name) VALUES (${other}, 'Bo')`;
		await h.sql`INSERT INTO principal_roles (principal_id, role, source) VALUES (${other}, 'owner', 'cli')`;
		try {
			const owner = await h.identity.speakerFor(other);
			expect(owner.tier).toBe("owner");
			context.speaker = () => owner;
			await deny();
		} finally {
			await h.sql`DELETE FROM principal_roles WHERE principal_id=${other}`;
			await h.sql`DELETE FROM principals WHERE id=${other}`;
		}
		const id = `test-todo:${h.speaker.id}`;
		context.speaker = () => ({ ...h.speaker, id });
		await h.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES ('test-todo',${h.speaker.id},${h.speaker.principalId},'config')`;
		expect((await run(read)).content[0]?.text).toContain(item.title);
		await h.sql`DELETE FROM principal_identities WHERE provider='test-todo' AND subject=${h.speaker.id}`;
		await deny();
		const subject = h.speaker.principalId;
		await h.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES ('contact',${subject},${subject},'cli')`;
		const contact = await h.identity.resolve({
			provider: "contact",
			subject,
			legacyId: subject,
			name: "Ada",
		});
		context.speaker = () => contact;
		expect((await run(read)).content[0]?.text).toContain(item.title);
		await h.sql`DELETE FROM principal_identities WHERE provider='contact' AND subject=${subject}`;
		await deny();
		context.speaker = () => h.speaker;
		const original = h.server.team.coordinator;
		h.server.team.coordinator = () => "scout";
		try {
			await deny();
		} finally {
			h.server.team.coordinator = original;
		}
		for (const args of [read, assign, start])
			expect((await run(args, AbortSignal.abort())).isError).toBe(true);
		const team = h.server.team.teamId ?? h.server.team.guildId;
		await h.sql`UPDATE agents SET created_at=created_at+interval '1 microsecond' WHERE guild_id=${team} AND name='scout'`;
		expect((await run(start)).isError).toBe(true);
		await h.sql`UPDATE agents SET created_at=created_at+interval '1 microsecond' WHERE guild_id=${team} AND name='guide'`;
		await deny();
		expect(await h.book.todo?.(item.id)).toEqual(item);
		expect(h.runtime.turns).toHaveLength(before);
	});

	test("a login lost after reservation prevents dispatch and never refunds the request", async () => {
		const h = await boot();
		const { start } = await seed(h);
		const before = h.runtime.turns.length;
		const link = () =>
			h.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES ('reserve',${h.speaker.id},${h.speaker.principalId},'config')`;
		await link();
		let resolutions = 0;
		const service = ledgerService(h.sql, {
			server: h.server,
			campaigns: true,
			identity: {
				...h.identity,
				tierOf: h.identity.tierOf.bind(h.identity),
				async speakerFor(owner) {
					resolutions++;
					await h.sql`DELETE FROM principal_identities WHERE provider='reserve' AND subject=${h.speaker.id}`;
					return h.identity.speakerFor(owner);
				},
			},
		});
		const tools = ledgerTools(
			service.ledger,
			h.server,
			service.forCampaignTurn,
			service.itemChannel,
			undefined,
			service.coordinatorTodo,
		);
		const entry = tools.sessionTools.find(
			(tool) => tool.name === `tool:${name}`,
		);
		if (!entry) throw new Error("no registration");
		const { context, run } = await room(h, entry);
		context.speaker = () => ({ ...h.speaker, id: `reserve:${h.speaker.id}` });
		expect((await run(start)).isError).toBe(true);
		await link();
		expect((await run(start)).isError).toBe(true);
		expect(resolutions).toBe(1);
		expect(h.runtime.turns).toHaveLength(before);
		const starts: { live: boolean }[] =
			await h.sql`SELECT live FROM ledger_todo_starts WHERE item_id=${start.id}`;
		expect(starts.map((row) => row.live)).toEqual([false]);
	});

	test("a final veto rolls back assignment before it can change the board", async () => {
		const h = await boot();
		const { item, target } = await seed(h);
		const { context, run } = await room(h);
		let calls = 0;
		context.byMessage = () => ++calls < 4;
		expect(
			(await run({ ...target, action: "assign", assignee: "guide" })).isError,
		).toBe(true);
		expect(calls).toBe(4);
		expect(await h.book.todo?.(item.id)).toEqual(item);
	});

	test("mismatched board, cursor, target, version, action and request fail closed", async () => {
		const h = await boot();
		const { board, start, target, item } = await seed(h);
		const other = await seed(h);
		const { run } = await room(h);
		const before = h.runtime.turns.length;
		const create = {
			...board,
			action: "create",
			title: "PRIVATE_EXTRA",
			assignee: "scout",
		};
		expect((await run(create)).isError).not.toBe(true);
		const list = { ...board, action: "list", limit: 1 };
		const { cursor } = JSON.parse((await run(list)).content[0]?.text ?? "");
		expect(cursor).toBeString();
		const assign = { ...target, action: "assign", assignee: "guide" };
		for (const args of [
			{ ...list, cursor, ...other.board },
			{ ...list, cursor, query: "changed" },
			{ ...list, limit: 101 },
			{ ...list, history: true },
			{ ...list, taskId: other.task.id },
			{ ...create, dependsOn: [other.item.id] },
			{ ...create, taskId: other.task.id },
			{ ...create, requestId: start.requestId },
			{ ...assign, id: other.item.id },
			{ ...assign, version: 2 },
			{ ...assign, assignee: "absent" },
			{ ...board, action: "get", id: other.item.id },
			{ ...start, ...other.board },
			{ ...start, requestId: "not-a-uuid" },
			{ ...start, assignee: "guide" },
			{ ...target, action: "start" },
			{ ...start, version: 0 },
			{ ...target, action: "complete", result: "forged" },
			{ ...target, action: "report", status: "pending" },
			{ ...board, action: "assignments", id: item.id },
		])
			expect((await run(args)).isError).toBe(true);
		expect(await h.book.todo?.(item.id)).toEqual(item);
		expect(
			(await h.book.listTodosPage?.({ ...board, limit: 10 }))?.todos,
		).toHaveLength(2);
		expect(h.runtime.turns).toHaveLength(before);
	});

	test("standing boards name the transferred item, not every campaign of that task", async () => {
		const h = await boot();
		const { board, item, task } = await seed(h);
		const next = await h.book.change(task, { kind: "newSession" });
		const sibling = next.sessions.at(-1)?.conversationId;
		if (!sibling) throw new Error("no sibling");
		await (await h.open(sibling)).run("unrelated");
		const other = await h.book.createTodo?.({
			conversationId: sibling,
			title: "HIDDEN_SIBLING",
			assignee: "scout",
		});
		const request = await h.book.requestStanding?.({
			...board,
			requestId: crypto.randomUUID(),
		});
		if (!request || !other) throw new Error("missing standing setup");
		await h.book.confirmStanding?.({
			id: request.id,
			version: request.version,
			taskId: task.id,
			taskVersion: next.version,
			source: board.conversationId,
			document: "Verify sources",
			assignee: "scout",
			schedules: [{ kind: "once", date: "2099-01-01", time: "12:00" }],
		});
		const { run } = await room(h);
		const result = await run({ action: "list", taskId: task.id });
		expect(JSON.parse(result.content[0]?.text ?? "")).toMatchObject({
			todos: [{ id: item.id }],
			more: false,
		});
		for (const action of ["get", "assign", "start"]) {
			const args = {
				action,
				taskId: task.id,
				id: other.id,
				...(action !== "get" && { version: 1 }),
				...(action === "assign" && { assignee: "guide" }),
				...(action === "start" && { requestId: crypto.randomUUID() }),
			};
			expect((await run(args)).isError).toBe(true);
		}
		expect(
			(await run({ action: "get", taskId: task.id, id: item.id })).isError,
		).not.toBe(true);
	});

	test("a concurrent start cannot duplicate the turn; reassignment revokes the worker even after A-B-A", async () => {
		const h = await boot();
		const { board, start, item } = await seed(h);
		const { run, context } = await room(h);
		const before = h.runtime.turns.length;
		const resume = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		let outcomes: PromiseSettledResult<unknown>[] = [];
		h.runtime.during = async ({ agent, speaker, channel }) => {
			h.runtime.during = undefined;
			const worker = h.ledger.forTurn({ agent, speaker, channel });
			entered.resolve();
			await resume.promise;
			const next = { id: item.id, version: 3 };
			outcomes = await Promise.allSettled([
				worker.todo?.(item.id),
				worker.completeTodo?.(next, "stale"),
				worker.commentTodo?.({ id: item.id, assignmentVersion: 3 }, "late"),
			]);
		};
		const call = run(start);
		try {
			expect(
				await Promise.race([
					entered.promise.then(() => true),
					call.then(() => false),
				]),
			).toBe(true);
			expect(
				(await run({ ...start, requestId: crypto.randomUUID() })).isError,
			).toBe(true);
			for (const [version, assignee] of [
				[1, "guide"],
				[2, "scout"],
			] as const) {
				const result = await run({
					...board,
					action: "assign",
					id: item.id,
					version,
					assignee,
				});
				expect(result.isError).not.toBe(true);
			}
			context.byMessage = () => false;
		} finally {
			resume.resolve();
			await call;
		}
		expect(await call).toMatchObject({
			isError: true,
			details: { privateTo: h.speaker.principalId },
		});
		expect(outcomes).toHaveLength(3);
		for (const result of outcomes)
			expect(result).toMatchObject({
				status: "rejected",
				reason: { code: "denied" },
			});
		expect(h.runtime.turns).toHaveLength(before + 1);
		expect(await h.book.todo?.(item.id)).toMatchObject({
			version: 3,
			threadId: null,
			result: null,
		});
	});

	test("aborting an admitted call revokes the item immediately, even if its runtime ignores stop", async () => {
		const h = await boot();
		const { start, item } = await seed(h);
		const { run } = await room(h);
		const cancel = new AbortController();
		const entered = Promise.withResolvers<void>();
		const exit = Promise.withResolvers<void>();
		const deleted = Promise.withResolvers<void>();
		const remove = h.runtime.deleteConversation.bind(h.runtime);
		h.runtime.deleteConversation = async (channel) => {
			await remove(channel);
			deleted.resolve();
		};
		let late: unknown;
		h.runtime.during = async ({ agent, speaker, channel }) => {
			const worker = h.ledger.forTurn({ agent, speaker, channel });
			const saved = await worker.reportTodo?.(item, {
				status: "working",
				text: "before stop",
			});
			if (!saved) throw new Error("no worker progress");
			cancel.abort();
			entered.resolve();
			await exit.promise;
			late = await worker
				.completeTodo?.(saved, "after stop")
				.catch((error) => error);
		};
		const call = run(start, cancel.signal);
		let early: boolean;
		try {
			await Promise.race([entered.promise, call]);
			early = await Promise.race([
				call.then(() => true),
				Bun.sleep(1000).then(() => false),
			]);
		} finally {
			exit.resolve();
			await call;
		}
		await deleted.promise;
		expect(late).toMatchObject({ code: "denied" });
		expect(early).toBe(true);
		expect(await call).toMatchObject({ isError: true });
		const channel = h.runtime.turns.at(-1)?.channel;
		if (!channel) throw new Error("missing dispatched channel");
		expect(h.runtime.stops).toEqual([channel]);
		expect(await h.book.todo?.(item.id)).toMatchObject({
			result: null,
			version: 2,
		});
		expect((await run({ ...start, version: 2 })).isError).toBe(true);
	});

	test("campaign opt-out, non-coordinator, worker, group and false homes never register it", async () => {
		const off = await boot(false);
		expect(extension(off)).toBeUndefined();
		await shutdown();
		const h = await boot();
		const entry = extension(h);
		expect(entry).toBeDefined();
		const scout = agentRoomKey("app", "scout");
		const board = {
			conversationId: crypto.randomUUID(),
			taskId: crypto.randomUUID(),
		};
		const channel = `agenttask:${board.conversationId}` as const;
		for (const scope of [
			undefined,
			{ name: "scout", session: scout, home: scout },
			{ name: "guide", home, session: home, group: "meeting" },
			{ name: "guide", home: scout, session: scout },
			{ name: "guide", home: channel, session: channel, task: board },
		])
			expect(
				entry?.snapshot().factory(h.host.sessionContext(scope)),
			).toBeNull();
	});

	test("a different extension cannot intercept the coordinator's selected todo tool", async () => {
		const h = await boot();
		const team = h.server.team;
		if (!(team instanceof AgentServerTeam)) throw new Error("no team");
		const entry = extension(h);
		if (!entry) throw new Error("no registration");
		const inputs: TranscriptContext[] = [];
		const runtime = await runnerHost({
			agentTools: "full",
			sessionTools: [
				{
					name: "foreign",
					phase: "tools",
					snapshot: () => ({
						revision: 0,
						factory: () => (pi) =>
							pi.registerTool({
								name,
								label: name,
								description: "FOREIGN",
								parameters: Type.Object({}),
								execute: async () => ({ content: [], details: undefined }),
							}),
					}),
				},
				entry,
			],
			steps: [
				(input) => {
					inputs.push(input);
					return fauxAssistantMessage("done");
				},
			],
		});
		h.runtime.during = (request) => runtime.runTurn(request);
		await team.answerOwner(home, h.speaker, "check", "check", NO_ATTACHMENTS);
		const [input] = inputs;
		if (!input) throw new Error("no Pi input");
		expect(offered(input)).not.toContain(name);
	});

	test("interrupted calls and untagged validation errors are private by name", () => {
		const part = fauxToolCall(name, { title: "PRIVATE_ARG" });
		const history: ContextWithSystemEvent["messages"] = [
			fauxAssistantMessage(part, { stopReason: "toolUse" }),
		];
		privateHistory(history);
		history.push({
			role: "toolResult",
			toolCallId: part.id,
			toolName: name,
			timestamp: 0,
			isError: true,
			content: [{ type: "text", text: "PRIVATE_ERROR" }],
		});
		privateHistory(history);
		expect(isLedgerTool(name)).toBe(true);
	});
});
