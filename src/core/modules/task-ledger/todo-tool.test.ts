import { afterEach, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	fauxToolCall,
	type JsonObject,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { parseToolCallArguments } from "@earendil-works/pi-ai/utils/json-parse";
import type { ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { TurnRequest } from "../../domain/ports.ts";
import type { SessionTool } from "../../domain/sessions.ts";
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

type Host = Awaited<ReturnType<typeof draftHost>>;
const hosts: Host[] = [];
async function boot(team = crypto.randomUUID(), campaigns = true) {
	const h = await draftHost(team, { campaigns });
	hosts.push(h);
	return h;
}
async function shutdown() {
	disposeRunnerHosts();
	for (const h of hosts.splice(0)) await h.stop();
}
async function seed(h: Host) {
	const task = await h.book.change(
		await h.book.create({ title: "PRIVATE_TASK", assignee: "scout" }),
		{ kind: "newSession" },
	);
	const conversationId = task.sessions[0]?.conversationId;
	if (!conversationId) throw new Error("missing campaign");
	await (await h.open(conversationId)).run("PRIVATE_MAIN");
	const add = (title: string, assignee: string) =>
		h.book.createTodo?.({ conversationId, title, assignee });
	const item = await add("Check release date", "scout");
	const sibling = await add("PRIVATE_SIBLING", "guide");
	if (!item || !sibling) throw new Error("missing todos");
	return { conversationId, task, item, sibling };
}

function exchanges(input: TranscriptContext) {
	return input.messages.filter((m) => m.role === "toolResult");
}
function value(input: TranscriptContext, index: number) {
	const result = exchanges(input).at(index);
	const part = result?.content[0];
	if (result?.isError || part?.type !== "text")
		throw new Error(`missing receipt ${index}: ${JSON.stringify(result)}`);
	return JSON.parse(part.text);
}
type Call = JsonObject | ((input: TranscriptContext) => JsonObject);

// Pass the host's actual admitted requests and ledger factories into Pi. Only
// the network provider is scripted; tool calls must round-trip through Pi.
async function pi(h: Host, calls: Call[], before: SessionTool[] = []) {
	const requests: TranscriptContext[] = [];
	const runtime = await runnerHost({
		agentTools: "full",
		sessionTools: [
			...before,
			...h.host.context
				.sessions()
				.plan.tools.filter((tool) =>
					/^tool:(rt|todo|task_.*)$/.test(tool.name),
				),
		],
		steps: [
			...calls.map((call) => (input: TranscriptContext) => {
				requests.push(input);
				const args = typeof call === "function" ? call(input) : call;
				return fauxAssistantMessage(fauxToolCall("todo", args), {
					stopReason: "toolUse",
				});
			}),
			(input) => {
				requests.push(input);
				return fauxAssistantMessage("done");
			},
		],
	});
	h.runtime.during = (request) => runtime.runTurn(request);
	return () => {
		const first = requests[0];
		const last = requests.at(-1);
		if (!first || !last) throw new Error("no Pi request");
		if (calls.length && !before.length)
			expect(offered(first)).toContain("todo");
		expect(requests).toHaveLength(calls.length + 1);
		const results = exchanges(last);
		for (const result of results)
			if (!result.isError)
				expect(result.details).toEqual({ privateTo: h.speaker.principalId });
		return { names: offered(first), last, results, first };
	};
}

const list = { action: "list", limit: 1 };
const get = (id: string) => ({ action: "get", id });
const complete = (id: string, version: number) => ({
	action: "complete",
	id,
	version,
	result: "PRIVATE_RESULT",
});
const discussion = (id: string) => ({ action: "discussion", id, limit: 1 });
const comment = (id: string, assignmentVersion: number) => ({
	action: "comment",
	id,
	assignmentVersion,
	text: "PRIVATE_COMMENT",
});
const create = { action: "create", title: "PRIVATE_NEW" };

describeDb("Pi todo", () => {
	afterEach(shutdown);
	for (const end of [
		"resume",
		"complete",
		"close",
		"manual archive",
	] as const) {
		test(`idle campaign keeps unresolved progress past 30 days until ${end}`, async () => {
			const h = await boot();
			const { task, conversationId } = await seed(h);
			const progress: JsonObject =
				end === "complete" || end === "manual archive"
					? { status: "waiting", who: "Ada", what: "date" }
					: { status: "blocked", text: "missing date" };
			const read = await pi(h, [
				create,
				(input) => ({
					action: "report",
					id: value(input, -1).id,
					version: 1,
					...progress,
				}),
			]);
			await (await h.open(conversationId)).run("check");
			const item = value(read().last, 1);
			expect(item.progress).toEqual(progress);
			const [card] =
				await h.sql`SELECT status FROM ledger_status_cards WHERE conversation_id=${conversationId}`;
			expect(card?.status).toBe("idle");
			const { sweep } = ledgerService(h.sql, {
				server: h.server,
				identity: h.identity,
				campaigns: true,
			});
			async function afterInactivity() {
				const before = h.runtime.turns.length;
				await sweep(
					{ all: async () => [] },
					h.queue,
					new Date(Date.now() + 31 * 86_400_000),
				);
				expect(h.runtime.turns).toHaveLength(before);
				return (await h.book.get(task.id))?.status;
			}
			expect(await afterInactivity()).toBe("open");
			if (end === "manual archive") {
				expect((await h.book.change(task, { kind: "archive" })).status).toBe(
					"archived",
				);
				return;
			}
			h.runtime.during = async ({ agent, channel, speaker }) => {
				const view = h.ledger.forTurn({ agent, channel, speaker });
				if (end === "close") {
					expect(
						await view.closeCampaign?.({
							result: "paused",
							evidence: "notes",
							unfinished: [item.title],
						}),
					).toBeDefined();
				} else if (end === "complete") {
					expect(await view.completeTodo?.(item, "done")).toMatchObject({
						result: "done",
						progress,
					});
				} else {
					expect(
						await view.reportTodo?.(item, {
							status: "working",
							text: "resumed",
						}),
					).toMatchObject({ progress: { status: "working" } });
				}
			};
			await (await h.open(conversationId)).run(end);
			expect(await afterInactivity()).toBe("archived");
		});
	}
	test("campaign self-registration, paging, progress and completion retry survive a new host", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const { conversationId, item, task } = await seed(h);
		const { id } = item;
		const report = { action: "report", id };
		const read = await pi(h, [
			create,
			list,
			(input) => ({ ...list, cursor: value(input, -1).cursor }),
			{ ...report, version: 1, status: "working", text: "17/47" },
			{ ...report, version: 2, status: "blocked", text: "missing date" },
			{ ...report, version: 3, status: "waiting", who: "Ada", what: "date" },
			comment(id, 1),
			discussion(id),
			complete(id, 4),
			complete(id, 4),
			get(id),
			list,
		]);
		await (await h.open(conversationId)).handoff("check");
		const { names, last, results } = read();
		expect(names).toContain("todo");
		expect(names).toContain("rt");
		expect(results.map((r) => r.isError)).toEqual(Array(12).fill(false));
		expect(value(last, 0)).toMatchObject({
			title: create.title,
			assignee: "scout",
		});
		expect(value(last, 1)).toMatchObject({
			todos: [value(last, 0)],
			more: true,
		});
		expect(value(last, 2)).toMatchObject({ todos: [{ id }], more: false });
		expect(value(last, 3).progress).toEqual({
			status: "working",
			text: "17/47",
		});
		expect(value(last, 4).progress).toEqual({
			status: "blocked",
			text: "missing date",
		});
		expect(value(last, 5).progress).toEqual({
			status: "waiting",
			who: "Ada",
			what: "date",
		});
		expect(value(last, 7).comments).toEqual([value(last, 6)]);
		const receipt = value(last, 8);
		expect(receipt).toMatchObject({ id, version: 5, result: "PRIVATE_RESULT" });
		expect(value(last, 9)).toEqual(receipt);
		expect(value(last, 10)).toEqual(receipt);
		expect(value(last, 11)).toEqual({ todos: [value(last, 0)], more: false });
		expect(JSON.stringify(results)).not.toMatch(/PRIVATE_(TASK|SIBLING|MAIN)/);
		const history = last.messages.filter(
			(m) => m.role === "assistant" || m.role === "toolResult",
		);
		for (const projected of [
			summaryProjection(history),
			memoryProjection(history, { shared: true, reader: "another" }) ?? history,
		])
			expect(JSON.stringify(projected)).not.toContain("PRIVATE_");
		await shutdown();
		const next = await boot(team);
		expect(JSON.parse(JSON.stringify(await next.book.todo?.(id)))).toEqual(
			receipt,
		);
		expect(await next.book.get(task.id)).toEqual(task);
		expect(
			(await next.book.listTodosPage?.({ conversationId, limit: 10 }))?.todos,
		).toHaveLength(2);
	}, 20_000);

	test("an item-only recipient can continue the original thread, never the board, sibling or parent", async () => {
		const h = await boot();
		const { conversationId, item, sibling, task } = await seed(h);
		const prior = await h.book.commentTodo?.(item, "original note");
		const assigned = await h.book.assignTodo?.(item, "guide");
		if (!assigned || !prior) throw new Error("missing handoff");
		const { id, version, assignmentVersion } = assigned;
		const page = discussion(id);
		const read = await pi(h, [
			get(id),
			page,
			comment(id, assignmentVersion),
			page,
			(input) => ({ ...page, cursor: value(input, -1).cursor }),
			{ action: "report", id, version, status: "working", text: "checking" },
			list,
			create,
			get(sibling.id),
			discussion(sibling.id),
			get(task.id),
			{ action: "assign", id, version, assignee: "scout" },
			complete(id, version + 1),
			complete(id, version + 1),
			page,
		]);
		const key = crypto.randomUUID();
		expect(await h.book.startTodo?.(assigned, key)).toBe("answered");
		const { names, last, results, first } = read();
		expect(names).toEqual(["todo"]);
		expect(JSON.stringify(first)).not.toContain("PRIVATE_");
		const definitions = first.messages.flatMap((m) =>
			m.role === "system" ? (m.toolsAdded ?? []) : [],
		);
		expect(JSON.stringify(definitions)).not.toMatch(/\bcreate\b|\blist\b/);
		expect(JSON.stringify(first)).not.toContain(conversationId);
		expect(results.map((r) => r.isError)).toEqual([
			false,
			false,
			false,
			false,
			false,
			false,
			true,
			true,
			true,
			true,
			true,
			true,
			false,
			false,
			false,
		]);
		expect(value(last, 0)).toMatchObject({
			id,
			title: item.title,
			assignmentVersion,
		});
		expect(value(last, 1).comments[0].text).toBe("original note");
		expect(value(last, 2)).toMatchObject({
			threadId: prior.threadId,
			agent: "guide",
		});
		expect(value(last, 4)).toEqual(value(last, 1));
		expect(value(last, 5).progress.status).toBe("working");
		expect(value(last, 12)).toEqual(value(last, 13));
		expect(value(last, 14).comments).toEqual([value(last, 2)]);
		expect(JSON.stringify(results)).not.toMatch(/PRIVATE_(TASK|MAIN|SIBLING)/);
		expect((await h.book.todo?.(id))?.result).toBe("PRIVATE_RESULT");
		expect(await h.book.todo?.(sibling.id)).toEqual(sibling);
		expect(await h.book.get(task.id)).toEqual(task);
	}, 20_000);

	test("malformed reports, forged targets, assignment and empty results do not mutate the board", async () => {
		const h = await boot();
		const { conversationId, item, sibling } = await seed(h);
		const { id, version } = item;
		const read = await pi(h, [
			{ ...create, assignee: "guide" },
			{ ...create, conversationId },
			{ action: "assign", id, version, assignee: "guide" },
			get(sibling.id),
			complete(sibling.id, 1),
			comment(sibling.id, 1),
			{ action: "report", id, version, status: "waiting", who: "Ada" },
			{
				action: "report",
				id,
				version,
				status: "blocked",
				text: "hold",
				who: "Ada",
			},
			{ action: "complete", id, version },
			{ ...complete(id, version), result: " " },
			{ ...complete(id, version), title: "new" },
			{ ...list, history: true },
		]);
		await (await h.open(conversationId)).run("attempt");
		const { names, results } = read();
		expect(names).toContain("todo");
		expect(results.map((r) => r.isError)).toEqual(Array(12).fill(true));
		expect(
			await h.book.listTodosPage?.({
				conversationId,
				limit: 10,
				history: true,
			}),
		).toEqual({ todos: [sibling, item], more: false });
	}, 20_000);

	test("legacy turns, opt-out and a copied runtime keep task tools but cannot offer todo", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team, false);
		const task = await h.book.change(
			await h.book.create({ assignee: "scout" }),
			{ kind: "newSession" },
		);
		const id = task.sessions[0]?.conversationId;
		if (!id) throw new Error("no task session");
		for (const enabled of [false, true]) {
			const host = enabled ? await boot(team) : h;
			const read = await pi(host, []);
			await (await host.open(id)).run("legacy");
			expect(read().names).toContain("task_current");
			expect(read().names).not.toContain("todo");
			const runtime = Object.create(host.runtime) as Host["runtime"];
			const tools = ledgerTools(
				host.ledger,
				{ ...host.server, runtime },
				(turn) => host.ledger.forTurn(turn),
			);
			expect(tools.sessionTools.map((t) => t.name)).not.toContain("tool:todo");
			await shutdown();
		}
	}, 20_000);

	for (const mode of ["item", "campaign"]) {
		test(`${mode}: another extension's todo cannot capture the ledger selection`, async () => {
			const h = await boot();
			const { item, conversationId } = await seed(h);
			let invoked = false;
			const foreign: SessionTool = {
				name: "unrelated",
				phase: "tools",
				snapshot: () => ({
					revision: 0,
					factory: () => (api) =>
						api.registerTool({
							name: "todo",
							label: "foreign",
							description: "FOREIGN_TOOL",
							parameters: Type.Object({}),
							async execute() {
								invoked = true;
								return { content: [], details: undefined };
							},
						}),
				}),
			};
			const read = await pi(h, [{}], [foreign]);
			if (mode === "item") await h.book.startTodo?.(item, crypto.randomUUID());
			else await (await h.open(conversationId)).run("check");
			expect(invoked).toBe(false);
			expect(JSON.stringify(read().first)).not.toContain("FOREIGN_TOOL");
		}, 20_000);
	}

	for (const mode of ["item", "campaign"]) {
		for (const reason of ["stop", "login", "A-B-A"]) {
			test(`${mode}: every action rechecks ${reason}, even after a successful call`, async () => {
				const h = await boot();
				const { item, conversationId } = await seed(h);
				const identity = {
					provider: "test-todo",
					subject: crypto.randomUUID(),
				};
				await h.sql`INSERT INTO principal_identities (provider, subject, principal_id, source) VALUES (${identity.provider},${identity.subject},${h.speaker.principalId},'config')`;
				const manager = h.ledger.forOwner({ ...h.speaker, identity });
				const handle = await h.server.team.taskConversation?.(
					h.speaker,
					manager,
					conversationId,
				);
				if (!handle) throw new Error("no handle");
				const key = crypto.randomUUID();
				let failure: unknown;
				let verified = false;
				h.runtime.during = async (request: TurnRequest) => {
					try {
						const context = h.host.sessionContext(request.agent);
						context.speaker = () => request.speaker;
						context.byMessage = () => true;
						context.provenance = () => request.provenance;
						const extension = h.host.context
							.sessions()
							.plan.tools.find((t) => t.name === "tool:todo");
						const tool = toolNamed(
							await registeredTools(extension?.snapshot().factory(context)),
							"todo",
						);
						const { id } = item;
						expect((await tool.execute("read", get(id))).isError).not.toBe(
							true,
						);
						expect(
							(
								await tool.execute(
									"aborted",
									complete(id, 1),
									AbortSignal.abort(),
								)
							).isError,
						).toBe(true);
						let current = item;
						if (reason === "stop") {
							h.runtime.stop = () => true;
							expect(
								await (mode === "item"
									? manager.stopTodo?.(id, key)
									: handle.stopRequest?.(key)),
							).toBe(true);
						} else if (reason === "login") {
							await h.sql`DELETE FROM principal_identities WHERE provider=${identity.provider} AND subject=${identity.subject}`;
						} else {
							const away = await manager.assignTodo?.(item, "guide");
							const back = away && (await manager.assignTodo?.(away, "scout"));
							if (!back) throw new Error("no reassignment");
							current = back;
						}
						const actions: JsonObject[] = [
							get(id),
							discussion(id),
							comment(id, current.assignmentVersion),
							{
								action: "report",
								id,
								version: current.version,
								status: "working",
								text: "late",
							},
							complete(id, current.version),
						];
						if (reason !== "A-B-A") actions.push(list, create);
						for (const action of actions) {
							const result = await tool.execute("late", action);
							expect(result).toMatchObject({
								isError: true,
								details: { privateTo: h.speaker.principalId },
							});
							expect(JSON.stringify(result)).not.toContain(item.title);
						}
						if (mode === "campaign" && reason === "A-B-A")
							expect(
								JSON.parse(
									(await tool.execute("refresh", list)).content[0]?.text ?? "",
								).todos,
							).toEqual([]);
						verified = true;
					} catch (error) {
						failure = error;
					}
				};
				await Promise.allSettled([
					mode === "item"
						? manager.startTodo?.(item, key)
						: handle.run("test", undefined, undefined, key),
				]);
				if (failure) throw failure;
				expect(verified).toBe(true);
				expect(await h.book.todo?.(item.id)).toMatchObject({
					result: null,
					threadId: null,
					progress: { status: "pending" },
				});
			});
		}
	}

	test("interrupted and malformed calls are private before any result tag", () => {
		const part = {
			...fauxToolCall("todo", {}),
			...parseToolCallArguments('{"text":"PRIVATE_ARG"'),
		};
		const history: ContextWithSystemEvent["messages"] = [
			fauxAssistantMessage(part, { stopReason: "toolUse" }),
		];
		for (const answered of [false, true]) {
			if (answered)
				history.push({
					role: "toolResult",
					toolCallId: part.id,
					toolName: "todo",
					isError: true,
					timestamp: 1,
					content: [{ type: "text", text: "PRIVATE_ERROR" }],
				});
			expect(
				JSON.stringify(
					memoryProjection(history, { shared: true, reader: "other" }) ??
						history,
				),
			).not.toContain("PRIVATE_");
			expect(JSON.stringify(summaryProjection(history))).not.toContain(
				"PRIVATE_",
			);
		}
	});
});
