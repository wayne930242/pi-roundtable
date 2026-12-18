import { afterEach, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	fauxToolCall,
	type JsonObject,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { taskHandoffText } from "../../agents/agent-prompt.ts";
import type { TurnRequest } from "../../domain/ports.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import {
	disposeRunnerHosts,
	offered,
	runnerHost,
} from "../../testing/fixtures/runner-host.ts";
import { standingSchedules } from "../schedules/standing.ts";

const brief =
	"Verify the figures and cite sources. Do not publish without approval.";
const text = "The original table is here. Recalculate paragraph three.";
const title = "Recheck paragraph three";
const progress = {
	status: "waiting",
	who: "Ada",
	what: "missing source table",
} as const;
const submit = () => ({
	requestId: crypto.randomUUID(),
	recheck: async () => {},
	veto: () => false,
});
const closing = { result: "OLD_RESULT", evidence: "OLD_PROOF", unfinished: [] };
function must<T>(value: T | undefined): T {
	if (value === undefined) throw new Error("missing fixture receipt");
	return value;
}

type Host = Awaited<ReturnType<typeof draftHost>>;
const hosts: Host[] = [];
async function boot(campaigns = true) {
	const h = await draftHost(crypto.randomUUID(), { campaigns });
	hosts.push(h);
	return h;
}

function users(input: TranscriptContext) {
	return input.messages.flatMap((m) =>
		m.role !== "user"
			? []
			: [
					typeof m.content === "string"
						? m.content
						: m.content.map((p) => (p.type === "text" ? p.text : "")).join(""),
				],
	);
}

type Step = (
	input: TranscriptContext,
) => JsonObject | undefined | Promise<JsonObject | undefined>;
// Real Pi selection, history and tools on the host's admitted turn. Capture
// at the provider boundary, not the request the ledger sent to the runtime.
async function pi(
	h: Host,
	steps: (Step | undefined)[] = [undefined],
	before?: (turn: TurnRequest) => Promise<TurnRequest>,
) {
	const seen: TranscriptContext[] = [];
	const runtime = await runnerHost({
		agentTools: "full",
		sessionTools: h.host.context
			.sessions()
			.plan.tools.filter((t) => /^tool:(rt|todo|task_.*)$/.test(t.name)),
		steps: steps.map((step) => async (input) => {
			seen.push(input);
			const args = await step?.(input);
			return args
				? fauxAssistantMessage(fauxToolCall("todo", args), {
						stopReason: "toolUse",
					})
				: fauxAssistantMessage("OK");
		}),
	});
	h.runtime.runTurn = async (turn) =>
		runtime.runTurn(before ? await before(turn) : turn);
	// Item dispatch uses the bound runtime method, not its replacement above.
	h.runtime.during = (turn) => runtime.runTurn(turn);
	h.runtime.recentTranscript = runtime.recentTranscript.bind(runtime);
	return (index = 0) => must(seen[index]);
}

async function standing(h: Host) {
	const { book, runtime } = h;
	const draft = await book.create({
		work: { source: "PRIVATE_SOURCE" },
		assignee: "scout",
		title: "PRIVATE_TITLE",
		description: "OLD_HANDOFF",
	});
	const from = (await book.startDraft(draft, submit())).session.conversationId;
	const add = async (title: string, assignee = "scout") =>
		must(await book.createTodo?.({ conversationId: from, title, assignee }));
	const item = must(await book.reportTodo?.(await add(title), progress));
	await book.commentTodo?.(item, "PRIVATE_COMMENT");
	const other = await add("PRIVATE_OTHER", "guide");
	const done = await add("PRIVATE_DONE");
	const request = must(
		await book.requestStanding?.({
			taskId: draft.id,
			conversationId: from,
			requestId: crypto.randomUUID(),
		}),
	);
	const decision = await book.confirmStanding?.({
		id: request.id,
		version: request.version,
		taskId: draft.id,
		taskVersion: must(await book.get(draft.id)).version,
		source: from,
		document: brief,
		assignee: "scout",
		schedules: [{ kind: "once", date: "2099-05-01", time: "12:00" }],
	});
	expect(decision?.status).toBe("confirmed");
	runtime.during = async ({ agent, channel, speaker }) => {
		const worker = h.ledger.forTurn({ agent, channel, speaker });
		must(await worker.completeTodo?.(done, "PRIVATE_COMPLETE"));
		must(await worker.closeCampaign?.(closing));
	};
	expect((await (await h.open(from)).run("OLD_MESSAGE")).ok).toBe(true);
	runtime.during = undefined;
	const task = await book.change(must(await book.get(draft.id)), {
		kind: "edit",
		title: "PRIVATE_EDIT",
		description: "PRIVATE_UNCONFIRMED",
	});
	return { task, from, item, other, done };
}

async function ordinary(h: Host) {
	const task = await h.book.change(
		await h.book.change(
			await h.book.create({ title: "PIN_TITLE", description: brief }),
			{ kind: "assign", agent: "scout", handoff: "PIN_HANDOFF" },
		),
		{ kind: "newSession" },
	);
	const conversationId = must(task.sessions.at(-1)).conversationId;
	const handle = await h.open(conversationId);
	return { task, conversationId, handle };
}

describeDb("request-only campaign context", () => {
	afterEach(async () => {
		disposeRunnerHosts();
		for (const h of hosts.splice(0)) await h.stop();
	});
	test("a typed supplement carries the effective hold before any tool, including after the last todo is completed", async () => {
		const h = await boot();
		const { task, from, item, other, done } = await standing(h);
		const input = await pi(h, [
			() => ({
				action: "complete",
				id: item.id,
				version: item.version,
				result: "checked",
			}),
			undefined,
			undefined,
		]);
		const response = must(
			await h.book.startCampaign?.(task, { ...submit(), from, text }),
		);
		expect(response.status).toBe("answered");
		const id = response.session.conversationId;
		expect(await h.book.campaign?.(id)).toMatchObject({
			opening: { role: "user", text },
			brief: { description: brief },
		});
		expect((await h.book.todo?.(item.id))?.result).toBe("checked");
		const handle = await h.open(id);
		expect((await handle.recentTranscript(10)).map((m) => m.text)).toEqual([
			text,
			"OK",
		]);
		expect((await h.book.history(id))?.messages.map((m) => m.text)).toEqual([
			text,
			"OK",
		]);
		expect((await handle.run("continue")).ok).toBe(true);
		const first = input();
		expect(offered(first)).toEqual(expect.arrayContaining(["rt", "todo"]));
		expect(users(first).at(-1)).toBe(text);
		for (const context of [first, input(1), input(2)]) {
			const raw = JSON.stringify(context);
			expect(raw).not.toMatch(/OLD_|PRIVATE_/);
			for (const hidden of [other.id, done.id, from])
				expect(raw).not.toContain(hidden);
			expect(
				JSON.stringify(context.messages.filter((m) => m.role === "system")),
			).not.toContain(brief);
			expect(users(context).join("\n")).toContain(brief);
		}
		for (const wanted of [
			title,
			item.id,
			progress.who,
			progress.what,
			"waiting",
		])
			expect(users(first).join("\n")).toContain(wanted);
		expect(users(first)[0]).toMatch(/not .*approval/i);
		for (const later of [input(1), input(2)])
			expect(users(later).join("\n")).not.toContain(title);
	}, 20_000);

	for (const mode of ["manual", "scheduled"])
		test(`${mode}: the explicit handoff is present once, with the transferred unfinished work`, async () => {
			const h = await boot();
			const { task, item } = await standing(h);
			const input = await pi(h);
			if (mode === "manual") {
				expect((await h.book.startNextCampaign?.(task, submit()))?.status).toBe(
					"answered",
				);
			} else {
				const due = await must(standingSchedules(h.ledger))(
					new Date("2099-05-03"),
				);
				const run = must(await must(due[0]).claim(undefined));
				await run(() => false);
			}
			expect(users(input()).at(-1)).toBe(taskHandoffText(brief));
			expect(JSON.stringify(input()).split(brief)).toHaveLength(2);
			expect(JSON.stringify(input())).not.toMatch(/OLD_|PRIVATE_/);
			expect(users(input()).join("\n")).toContain(item.id);
			expect(users(input()).join("\n")).toContain(progress.what);
		}, 20_000);

	test("a prepared link on a later assignment sends the standing document, not a live edit, to Pi", async () => {
		const h = await boot();
		const { book } = h;
		const draft = await book.create({
			work: { source: "PRIVATE_SOURCE" },
			assignee: "guide",
			description: "PRIVATE_INITIAL",
		});
		const first = await book.startDraft(draft, submit());
		const reassigned = await book.change(must(await book.get(draft.id)), {
			kind: "assign",
			agent: "scout",
			handoff: "PRIVATE_ASSIGNMENT",
		});
		const prepared = await book.change(reassigned, { kind: "newSession" });
		const id = must(prepared.sessions.at(-1)).conversationId;
		const request = must(
			await book.requestStanding?.({
				taskId: draft.id,
				requestId: crypto.randomUUID(),
			}),
		);
		await book.confirmStanding?.({
			id: request.id,
			version: request.version,
			taskId: draft.id,
			taskVersion: prepared.version,
			source: first.session.conversationId,
			document: brief,
			assignee: "scout",
			schedules: [{ kind: "once", date: "2099-05-01", time: "12:00" }],
		});
		const confirmed = must(await book.get(draft.id));
		await book.changeStandingSchedule?.(draft.id, 0, "remove");
		const edited = await book.change(confirmed, {
			kind: "edit",
			title: "PRIVATE_TITLE",
			description: "PRIVATE_UNCONFIRMED\t\n'\\%_🍀",
		});
		const input = await pi(h, [undefined, undefined]);
		const repeat = must(await book.startNextCampaign?.(edited, submit()));
		expect(repeat.status).toBe("answered");
		expect(users(input()).at(-1)).toBe(taskHandoffText(brief));
		expect((await (await h.open(id)).run(text)).ok).toBe(true);
		expect(users(input(1)).at(-1)).toBe(text);
		for (const context of [input(), input(1)]) {
			expect(JSON.stringify(context)).not.toMatch(/PRIVATE_/);
			expect(users(context).join("\n").split(brief)).toHaveLength(2);
		}
		for (const cid of [id, repeat.session.conversationId])
			expect((await book.campaign?.(cid))?.brief).toEqual({
				version: confirmed.version,
				title: "",
				description: brief,
				handoff: "",
			});
	}, 20_000);

	test("ordinary dispatch uses the original pin; a closed follow-up cannot revive the board or deliver another handoff", async () => {
		const h = await boot();
		const { task, handle, conversationId } = await ordinary(h);
		const input = await pi(h, [undefined, undefined, undefined]);
		expect((await handle.run("start")).ok).toBe(true);
		await h.book.change(task, {
			kind: "edit",
			title: "PRIVATE_TITLE",
			description: "PRIVATE_EDIT",
		});
		await h.book.createTodo?.({ conversationId, title, assignee: "scout" });
		expect((await handle.run("resume")).ok).toBe(true);
		expect(users(input(1)).join("\n")).toContain(title);
		expect(JSON.stringify(input(1))).not.toContain("PRIVATE_");
		const original = h.runtime.runTurn;
		h.runtime.runTurn = async ({ agent, channel, speaker }) => {
			must(
				await h.ledger
					.forTurn({ agent, channel, speaker })
					.closeCampaign?.(closing),
			);
			return { ok: true, text: "OK" };
		};
		expect((await handle.run("finish")).ok).toBe(true);
		h.runtime.runTurn = original;
		expect(
			(
				await handle.followup?.(
					"why?",
					async () => {},
					() => false,
					crypto.randomUUID(),
				)
			)?.ok,
		).toBe(true);
		expect(users(input(2))).toEqual(["start", "resume", "why?"]);
		expect(JSON.stringify(input(2))).not.toMatch(
			/PRIVATE_|PIN_|Recheck paragraph|Do not publish/,
		);
		for (const part of ["PIN_TITLE", brief, "PIN_HANDOFF"])
			for (const context of [input(), input(1)])
				expect(users(context).join("\n").split(part)).toHaveLength(2);
	}, 20_000);

	test("the automatic page uses the default todo.list cursor and never loads later pages itself", async () => {
		const h = await boot();
		const { handle, conversationId } = await ordinary(h);
		await handle.run("start");
		for (let n = 0; n <= 10; n++)
			await h.book.createTodo?.({
				conversationId,
				title: `ROW_${n}_END`,
				assignee: "scout",
			});
		const input = await pi(h, [
			(first) => {
				const match = users(first)
					.join("\n")
					.match(/"cursor":"([^"]+)"/);
				return { action: "list", cursor: match?.[1] ?? "missing" };
			},
			undefined,
		]);
		expect((await handle.run("check")).ok).toBe(true);
		const shown = users(input()).join("\n");
		expect(shown).not.toContain("ROW_0_END");
		expect(shown.match(/ROW_\d+_END/g)).toHaveLength(10);
		const result = input(1).messages.find((m) => m.role === "toolResult");
		expect(result?.isError).toBe(false);
		expect(JSON.stringify(result)).toContain("ROW_0_END");
	}, 20_000);

	test("a returned assignment is visible only on a later admission and only with todo selected", async () => {
		const h = await boot();
		const { handle, conversationId } = await ordinary(h);
		await handle.run("start");
		const item = must(
			await h.book.createTodo?.({ conversationId, title, assignee: "scout" }),
		);
		const input = await pi(
			h,
			[undefined, undefined, undefined],
			async (turn) => {
				if (turn.text === "return") {
					const other = must(await h.book.assignTodo?.(item, "guide"));
					must(await h.book.assignTodo?.(other, "scout"));
				}
				if (turn.text === "brief")
					return {
						...turn,
						selection: { ...turn.selection, groups: [], tools: ["rt"] },
					};
				return turn;
			},
		);
		for (const message of ["return", "brief", "again"])
			expect((await handle.run(message)).ok).toBe(true);
		expect(offered(input())).toContain("todo");
		expect(offered(input(1))).not.toContain("todo");
		for (const context of [input(), input(1)]) {
			expect(users(context).join("\n")).toContain(brief);
			expect(JSON.stringify(context)).not.toContain(item.id);
		}
		expect(users(input(2)).join("\n")).toContain(item.id);
	}, 20_000);

	for (const mode of ["opt-out", "revoked", "unselected", "item"] as const)
		test(`${mode}: no automatic campaign data`, async () => {
			const h = await boot(mode !== "opt-out");
			const { handle, conversationId } = await ordinary(h);
			await handle.run("start");
			const item = await h.book.createTodo?.({
				conversationId,
				title,
				assignee: "scout",
			});
			const input = await pi(h, [undefined], async (turn) => {
				if (mode === "revoked")
					await (await h.book.startRun(conversationId)).finish(1, "idle");
				if (mode === "unselected")
					return {
						...turn,
						selection: { ...turn.selection, groups: [], tools: [] },
					};
				return turn;
			});
			if (mode === "item")
				expect(await h.book.startTodo?.(must(item), crypto.randomUUID())).toBe(
					"answered",
				);
			else if (mode === "revoked") {
				const [stale] = await Promise.allSettled([handle.run("ask")]);
				expect(stale).toMatchObject({
					status: "rejected",
					reason: { code: "denied" },
				});
			} else expect((await handle.run("ask")).ok).toBe(true);
			expect(JSON.stringify(input())).not.toMatch(/PIN_|Do not publish/);
			if (mode === "item") expect(offered(input())).toEqual(["todo"]);
			else expect(JSON.stringify(input())).not.toContain(title);
		}, 20_000);
});
