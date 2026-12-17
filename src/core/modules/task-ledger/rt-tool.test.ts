import { afterEach, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	fauxToolCall,
	type JsonObject,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";
import type { TurnRequest } from "../../domain/ports.ts";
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
import {
	type RegisteredTool,
	registeredTools,
	toolNamed,
} from "../../testing/run-tool.ts";
import type { TaskSummary } from "./ledger.ts";

type Host = Awaited<ReturnType<typeof draftHost>>;
const hosts: Host[] = [];
async function boot(team = crypto.randomUUID(), campaigns = true) {
	const host = await draftHost(team, { campaigns });
	hosts.push(host);
	return host;
}
async function shutdown() {
	disposeRunnerHosts();
	for (const h of hosts.splice(0)) await h.stop();
}

const finish = {
	action: "finish",
	result: "47 rows checked",
	evidence: "Table %_A",
	unfinished: ["Confirm the date"],
};
const propose = {
	action: "proposeStanding",
	reason: "PRIVATE_REASON",
	suggestedSchedule: "weekly",
	futureWork: "check each draft",
};
const current = { action: "current" };
const search = { action: "search", query: "%_a", limit: 1 };
const get = (conversationId: string) => ({ action: "get", conversationId });
const report = (version: number) => ({
	action: "report",
	version,
	text: "PRIVATE_NOTE",
});
async function prepare(h: Host, existing?: TaskSummary) {
	const assigned =
		existing ??
		(await h.book.change(
			await h.book.create({ title: "Check", description: "PRIVATE_BRIEF" }),
			{ kind: "assign", agent: "scout", handoff: "Use June" },
		));
	const task = await h.book.change(assigned, { kind: "newSession" });
	const id = task.sessions.at(-1)?.conversationId;
	if (!id) throw new Error("missing task session");
	return { task, id };
}

/** Real Pi session and agent selection, with a scripted provider in place of a network model. */
async function pi(h: Host, calls: JsonObject[]) {
	const requests: TranscriptContext[] = [];
	const runtime = await runnerHost({
		agentTools: "full",
		sessionTools: h.host.context
			.sessions()
			.plan.tools.filter(
				(tool) => tool.name.startsWith("tool:task_") || tool.name === "tool:rt",
			),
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
	return requests;
}

function selected(requests: TranscriptContext[]) {
	const first = requests[0];
	if (!first) throw new Error("no Pi request");
	return offered(first);
}

function exchanges(requests: TranscriptContext[]) {
	const last = requests.at(-1);
	if (!last) throw new Error("no Pi request");
	return last.messages.filter((message) => message.role === "toolResult");
}

async function tools(h: Host, request: TurnRequest) {
	const context = h.host.sessionContext(request.agent);
	context.speaker = () => request.speaker;
	context.byMessage = () => request.byMessage === true;
	context.provenance = () => request.provenance;
	const extension = h.host.context
		.sessions()
		.plan.tools.find((t) => t.name === "tool:rt");
	return registeredTools(extension?.snapshot().factory(context));
}

async function call(tool: RegisteredTool, args: Record<string, unknown>) {
	const result = await tool.execute(crypto.randomUUID(), args);
	expect(!!result.isError).toBe(false);
	return JSON.parse(result.content[0]?.text ?? "");
}

async function during<T>(
	h: Host,
	id: string,
	check: (tool: RegisteredTool, request: TurnRequest) => Promise<T>,
) {
	let result: { value: T } | { error: unknown } | undefined;
	h.runtime.during = async (request) => {
		try {
			result = {
				value: await check(toolNamed(await tools(h, request), "rt"), request),
			};
		} catch (error) {
			result = { error };
		}
	};
	try {
		const turn = await (await h.open(id)).run("PRIVATE_MESSAGE");
		if (!result) throw new Error("no dispatch");
		if ("error" in result) throw result.error;
		expect(turn.ok).toBe(true);
		return result.value;
	} finally {
		h.runtime.during = undefined;
	}
}

describeDb("rt on an assigned campaign turn", () => {
	afterEach(shutdown);

	test("Pi offers and executes rt on a handoff, using the pinned brief even on progress writes", async () => {
		const h = await boot();
		const { id, task } = await prepare(h);
		await (await h.open(id)).run("PRIVATE_MESSAGE");
		const edited = await h.book.change(task, {
			kind: "edit",
			title: "LATER",
			description: "LATER",
		});
		const requests = await pi(h, [
			current,
			report(edited.version),
			finish,
			search,
			get(id),
		]);
		expect(await (await h.open(id)).handoff("check")).toMatchObject({
			ok: true,
			text: "done",
		});
		const names = selected(requests);
		expect(
			names.filter((name) => name === "rt" || name.startsWith("task_")),
		).toEqual(["rt", "task_current", "task_defer", "task_report"]);
		const results = exchanges(requests);
		expect(results).toHaveLength(5);
		const history =
			requests
				.at(-1)
				?.messages.filter(
					(entry) => entry.role === "assistant" || entry.role === "toolResult",
				) ?? [];
		const elsewhere = memoryProjection(history, {
			shared: true,
			reader: "other",
		});
		for (const projection of [elsewhere ?? history, summaryProjection(history)])
			expect(JSON.stringify(projection)).not.toMatch(/PRIVATE_|47 rows|%_A/i);
		const values = results.map((message) => {
			expect(message.isError).toBe(false);
			expect(message.details).toEqual({ privateTo: h.speaker.principalId });
			const part = message.content[0];
			if (part?.type !== "text") throw new Error("missing result");
			return JSON.parse(part.text);
		});
		const pinned = {
			id: task.id,
			title: "Check",
			description: "PRIVATE_BRIEF",
			handoff: "Use June",
		};
		expect(values[0]).toMatchObject({
			...pinned,
			version: edited.version,
			progress: "",
		});
		expect(values[1]).toMatchObject({
			...pinned,
			version: edited.version + 1,
			progress: "PRIVATE_NOTE",
		});
		const receipt = await h.book.closing?.(task.id, id);
		expect(receipt).toMatchObject({
			conversationId: id,
			result: finish.result,
		});
		expect(values[2]).toEqual(JSON.parse(JSON.stringify(receipt)));
		expect(values[3]).toEqual({ more: false, closings: [values[2]] });
		expect(values[4]).toEqual(values[2]);
		expect(JSON.stringify(values)).not.toMatch(
			/LATER|PRIVATE_MESSAGE|history|sessions|lease|opening|files/,
		);
		expect(await h.book.get(task.id)).toMatchObject({
			status: "open",
			progress: "PRIVATE_NOTE",
			version: edited.version + 1,
		});
	}, 20_000);

	test("Pi rejects missing closing fields and forged targets without changing any record", async () => {
		const h = await boot();
		const a = await prepare(h);
		const b = await prepare(h);
		const requests = await pi(h, [
			current,
			{ action: "finish", result: "answer", evidence: "check" },
			{ ...finish, evidence: " " },
			{
				...report(a.task.version),
				taskId: b.task.id,
				actor: "guide",
				turnId: b.id,
			},
			{ ...finish, conversationId: b.id },
			{ action: "promote" },
		]);
		expect(await (await h.open(a.id)).run("ask")).toMatchObject({
			ok: true,
			text: "done",
		});
		expect(selected(requests)).toContain("rt");
		expect(exchanges(requests).map((r) => r.isError)).toEqual([
			false,
			true,
			true,
			true,
			true,
			true,
		]);
		for (const { id, task } of [a, b]) {
			expect(await h.book.get(task.id)).toEqual(task);
			expect(await h.book.closing?.(task.id, id)).toBeUndefined();
		}
	}, 20_000);

	test("same-task predecessor search survives restart; a source link and cursor never grant access", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const a = await prepare(h);
		const b = await prepare(h, a.task);
		const first = await during(h, a.id, (tool) => call(tool, finish));
		const second = await during(h, b.id, (tool) =>
			call(tool, { ...finish, result: "second" }),
		);
		await shutdown();
		const next = await boot(team);
		await during(next, a.id, async (tool) => {
			expect(await call(tool, finish)).toEqual(first);
			expect(
				(await tool.execute("edit", { ...finish, result: "rewrite" })).isError,
			).toBe(true);
		});
		const c = await prepare(
			next,
			await next.book.change(b.task, { kind: "assign", agent: "guide" }),
		);
		const cursor = await during(next, c.id, async (tool) => {
			const page = await call(tool, search);
			expect(page).toEqual({
				closings: [second],
				more: true,
				cursor: expect.any(String),
			});
			expect(await call(tool, { ...search, cursor: page.cursor })).toEqual({
				closings: [first],
				more: false,
			});
			expect(await call(tool, get(a.id))).toEqual(first);
			for (const query of ["PRIVATE_MESSAGE", "PRIVATE_BRIEF", "%_B", "_%"]) {
				expect(await call(tool, { ...search, query })).toEqual({
					closings: [],
					more: false,
				});
			}
			expect(
				(
					await tool.execute("wrong query", {
						...search,
						query: "47",
						cursor: page.cursor,
					})
				).isError,
			).toBe(true);
			return page.cursor;
		});
		const branch = await next.book.create({
			work: { source: a.id },
			description: "Only this text",
			assignee: "guide",
		});
		const { session } = await next.book.startDraft(branch, {
			requestId: crypto.randomUUID(),
			recheck: async () => {},
			veto: () => false,
		});
		await during(next, session.conversationId, async (tool) => {
			expect(await call(tool, search)).toEqual({ closings: [], more: false });
			for (const args of [get(a.id), { ...search, cursor }]) {
				const denied = await tool.execute("branch", args);
				expect(denied.isError).toBe(true);
				expect(JSON.stringify(denied)).not.toContain(first.result);
			}
		});
	}, 20_000);

	test("opt-out and legacy turns keep task tools without rt", async () => {
		const team = crypto.randomUUID();
		const old = await boot(team, false);
		const { id } = await prepare(old);
		for (const enabled of [false, true]) {
			const h = enabled ? await boot(team) : old;
			const requests = await pi(h, []);
			expect(await (await h.open(id)).run("legacy")).toMatchObject({
				ok: true,
			});
			expect(selected(requests)).toContain("task_current");
			expect(selected(requests)).not.toContain("rt");
			await shutdown();
		}
	}, 20_000);

	test("a helper or other principal cannot use the turn; a retained tool cannot borrow a sibling lease", async () => {
		const h = await boot();
		const a = await prepare(h);
		const b = await prepare(h, a.task);
		const retained = await during(h, a.id, async (tool, request) => {
			if (!request.agent) throw new Error("missing agent");
			const { task: _, ...helper } = request.agent;
			expect(await tools(h, { ...request, agent: helper })).toEqual([]);
			const wrong = {
				...request,
				speaker: { ...request.speaker, principalId: "missing" },
			};
			for (const candidate of await tools(h, wrong))
				expect((await candidate.execute("other", current)).isError).toBe(true);
			expect(
				(
					await tool.execute(
						"abort",
						report(b.task.version),
						AbortSignal.abort(),
					)
				).isError,
			).toBe(true);
			return tool;
		});
		const denied = async () => {
			for (const args of [
				current,
				report(b.task.version),
				propose,
				finish,
				search,
				get(a.id),
			])
				expect((await retained.execute("late", args)).isError).toBe(true);
		};
		await denied();
		await during(h, b.id, denied);
		expect(await h.book.get(a.task.id)).toEqual(b.task);
		expect(await h.book.closing?.(a.task.id, a.id)).toBeUndefined();
	});

	for (const reason of [
		"stop",
		"takeover",
		"reassign",
		"login revoked",
	] as const) {
		test(`${reason} invalidates every action, including a fresh page and a progress write`, async () => {
			const h = await boot();
			const a = await prepare(h);
			await during(h, a.id, (tool) => call(tool, finish));
			const b = await prepare(h, a.task);
			const identity = { provider: "rt-test", subject: crypto.randomUUID() };
			await h.sql`INSERT INTO principal_identities (provider, subject, principal_id, source) VALUES (${identity.provider},${identity.subject},${h.speaker.principalId},'config')`;
			const handle = await h.server.team.taskConversation?.(
				h.speaker,
				h.ledger.forOwner({ ...h.speaker, identity }),
				b.id,
			);
			if (!handle) throw new Error("no conversation");
			const key = crypto.randomUUID();
			const results: unknown[] = [];
			h.runtime.during = async (request) => {
				const tool = toolNamed(await tools(h, request), "rt");
				let version = (await call(tool, current)).version;
				if (reason === "stop") {
					h.runtime.stop = () => true;
					if (!(await handle.stopRequest?.(key)))
						throw new Error("stop failed");
				} else if (reason === "takeover") {
					await (await h.book.startRun(b.id)).finish(1, "idle");
				} else if (reason === "reassign") {
					const moved = await h.book.change(b.task, {
						kind: "assign",
						agent: "guide",
					});
					version = (
						await h.book.change(moved, { kind: "assign", agent: "scout" })
					).version;
				} else {
					await h.sql`DELETE FROM principal_identities WHERE provider=${identity.provider} AND subject=${identity.subject}`;
				}
				for (const args of [
					current,
					report(version),
					propose,
					finish,
					search,
					get(a.id),
				])
					results.push(await tool.execute("revoked", args));
			};
			await Promise.allSettled([
				handle.run("check", undefined, undefined, key),
			]);
			expect(results).toHaveLength(6);
			expect(await h.book.listStandingRequestsPage?.({ limit: 1 })).toEqual({
				requests: [],
				more: false,
			});
			for (const result of results)
				expect(result).toMatchObject({
					isError: true,
					details: { privateTo: h.speaker.principalId },
				});
			expect(JSON.stringify(results)).not.toMatch(/PRIVATE_|47 rows/);
			expect((await h.book.get(b.task.id))?.progress).toBe("");
			expect(await h.book.closing?.(b.task.id, b.id)).toBeUndefined();
		});
	}

	test("malformed or interrupted rt calls are private even before an owner tag exists", () => {
		const part = fauxToolCall("rt", { query: "PRIVATE_ARG" });
		const messages: ContextWithSystemEvent["messages"] = [
			fauxAssistantMessage(part, { stopReason: "toolUse" }),
		];
		for (const answered of [false, true]) {
			if (answered)
				messages.push({
					role: "toolResult",
					toolCallId: part.id,
					toolName: "rt",
					timestamp: 2,
					isError: true,
					content: [{ type: "text", text: "PRIVATE_ERROR" }],
				});
			expect(
				JSON.stringify(
					memoryProjection(messages, { shared: true, reader: "other" }) ??
						messages,
				),
			).not.toContain("PRIVATE_");
			expect(JSON.stringify(summaryProjection(messages))).not.toContain(
				"PRIVATE_",
			);
		}
	});
});
