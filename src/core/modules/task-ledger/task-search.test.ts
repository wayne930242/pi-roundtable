import { afterEach, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	fauxToolCall,
	type JsonObject,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { AgentServerTeam } from "../../agents/agent-team.ts";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { NO_ATTACHMENTS } from "../../domain/attachment.ts";
import { contactsOf } from "../../identity/identity-view.ts";
import { silentLogger } from "../../kernel/log.ts";
import { admitMessage } from "../../routing/admit-message.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import {
	disposeRunnerHosts,
	offered,
	runnerHost,
} from "../../testing/fixtures/runner-host.ts";
import { registeredTools, toolNamed } from "../../testing/run-tool.ts";
import type { TaskLedgerView } from "./ledger.ts";

const home = agentRoomKey("app", "guide");
const name = "task_search";
const query = "audit_%";
const filters = { query, status: "open" };
type Host = Awaited<ReturnType<typeof draftHost>>;
const hosts: Host[] = [];
async function boot() {
	const h = await draftHost(crypto.randomUUID(), { campaigns: true });
	hosts.push(h);
	return h;
}
async function room(h: Host) {
	const context = h.host.sessionContext({ session: home, home, name: "guide" });
	context.byMessage = () => true;
	context.speaker = () => h.speaker;
	const entry = h.host.context
		.sessions()
		.plan.tools.find((t) => t.name === `tool:${name}`);
	const tool = toolNamed(
		await registeredTools(entry?.snapshot().factory(context)),
		name,
	);
	return {
		context,
		run: (args: JsonObject, signal?: AbortSignal) =>
			tool.execute("find", args, signal),
	};
}
function observe(h: Host, visit: (book: TaskLedgerView) => void) {
	const turn = h.ledger.forTurn;
	h.ledger.forTurn = (input) => {
		const book = turn(input);
		visit(book);
		return book;
	};
}
function receipts(input: TranscriptContext) {
	return input.messages.filter((m) => m.role === "toolResult");
}
function page(input: TranscriptContext, index: number) {
	const result = receipts(input)[index];
	const part = result?.content[0];
	if (result?.isError || part?.type !== "text")
		throw new Error(`missing page ${index}`);
	return JSON.parse(part.text);
}

describeDb("coordinator duplicate search", () => {
	afterEach(async () => {
		disposeRunnerHosts();
		for (const h of hosts.splice(0)) await h.stop();
	});

	test("Pi repeats the same filters through the last page, never the unbounded list", async () => {
		const h = await boot();
		const team = h.server.team;
		if (!(team instanceof AgentServerTeam)) throw new Error("missing team");
		const ids: string[] = [];
		for (let i = 0; i < 12; i++)
			ids.unshift((await h.book.create({ title: `AUDIT_% ${i}` })).id);
		await h.book.change(await h.book.create({ title: query }), {
			kind: "complete",
		});
		await h.book.create({ title: "auditXX" });
		let unbounded = 0;
		observe(h, (book) => {
			const list = book.list;
			book.list = (input) => {
				unbounded++;
				return list(input);
			};
		});
		const turns: TranscriptContext[] = [];
		const calls: ((input: TranscriptContext) => JsonObject)[] = [
			() => filters,
			(input) => ({ ...filters, limit: 1, cursor: page(input, 0).cursor }),
			(input) => ({ ...filters, cursor: page(input, 1).cursor }),
			(input) => ({ query, cursor: page(input, 0).cursor }),
			(input) => ({
				...filters,
				query: "audit",
				cursor: page(input, 0).cursor,
			}),
			() => ({ ...filters, limit: 101 }),
			() => ({ ...filters, limit: 0 }),
		];
		const pi = await runnerHost({
			agentTools: "full",
			sessionTools: h.host.context
				.sessions()
				.plan.tools.filter((t) => t.name.startsWith("tool:task_")),
			steps: [
				...calls.map((args) => (input: TranscriptContext) => {
					turns.push(input);
					return fauxAssistantMessage(fauxToolCall(name, args(input)), {
						stopReason: "toolUse",
					});
				}),
				(input) => {
					turns.push(input);
					return fauxAssistantMessage("done");
				},
			],
		});
		h.runtime.during = (request) => pi.runTurn(request);
		await team.answerOwner(home, h.speaker, "check", "check", NO_ATTACHMENTS);
		const first = turns[0],
			last = turns.at(-1);
		if (!first || !last) throw new Error("no Pi requests");
		expect(offered(first)).toContain(name);
		expect(page(last, 0)).toMatchObject({
			tasks: ids.slice(0, 10).map((id) => ({ id })),
			more: true,
			cursor: expect.any(String),
		});
		expect(page(last, 1)).toMatchObject({
			tasks: [{ id: ids[10] }],
			more: true,
			cursor: expect.any(String),
		});
		expect(page(last, 2)).toMatchObject({
			tasks: [{ id: ids[11] }],
			more: false,
		});
		expect(page(last, 2)).not.toHaveProperty("cursor");
		expect(receipts(last).map((r) => r.isError)).toEqual([
			false,
			false,
			false,
			true,
			true,
			true,
			true,
		]);
		for (const result of receipts(last).slice(0, 5))
			expect(result.details).toEqual({ privateTo: h.speaker.principalId });
		expect(unbounded).toBe(0);
	}, 20_000);

	test("a cached tool rechecks the linked owner on every page", async () => {
		const h = await boot();
		const { context, run } = await room(h);
		for (let i = 0; i < 2; i++) await h.book.create({ title: query });
		const id = h.speaker.principalId;
		context.speaker = () => ({ ...h.speaker, id: `search:${id}` });
		await h.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES ('search',${id},${id},'config')`;
		const first = await run({ ...filters, limit: 1 });
		const { cursor } = JSON.parse(first.content[0]?.text ?? "null");
		await h.sql`DELETE FROM principal_identities WHERE provider='search' AND subject=${id}`;
		const denied = await run({ ...filters, cursor });
		expect(denied.isError).toBe(true);
		expect(JSON.stringify(denied)).not.toContain(query);
		expect(cursor).toBeString();
		context.speaker = () => h.speaker;
		expect((await run({ ...filters, cursor })).isError).toBe(true);
		expect((await run(filters)).content[0]?.text).toContain(query);
	});

	test("a legacy contact loses fresh and continued search when unlinked, even with the same owner id", async () => {
		const h = await boot();
		const { context, run } = await room(h);
		for (let i = 0; i < 2; i++) await h.book.create({ title: query });
		const id = h.speaker.principalId;
		await h.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES ('contact',${id},${id},'cli')`;
		const admitted = await admitMessage(
			{
				name: "room",
				priority: 0,
				owns: () => true,
				startFresh: async () => "room",
				admit: () => ({ kind: "turn", run: async () => {}, failure: "failed" }),
			},
			{
				channel: home,
				messageId: "check",
				text: "check",
				attachments: [],
				actor: { provider: "contact", subject: id, legacyId: id, name: "Ada" },
				authorId: id,
				authorName: "Ada",
				authorIsBot: false,
				authorRoleIds: [],
				isDirect: true,
				mentionsBot: false,
				repliesToBot: false,
			},
			{
				logger: silentLogger(),
				contacts: contactsOf(h.identity),
				warned: new Set(),
			},
		);
		const contact = admitted?.message.speaker;
		expect(contact).toMatchObject({ id, principalId: id, tier: "owner" });
		context.speaker = () => contact;
		const first = await run({ ...filters, limit: 1 });
		const { cursor } = JSON.parse(first.content[0]?.text ?? "null");
		expect(cursor).toBeString();
		await h.sql`DELETE FROM principal_identities WHERE provider='contact' AND subject=${id}`;
		expect(await h.identity.tierOf(id)).toBe("owner");
		const results = [await run(filters), await run({ ...filters, cursor })];
		expect(results.map((result) => result.isError)).toEqual([true, true]);
		expect(JSON.stringify(results)).not.toContain(query);
		context.speaker = () => h.speaker;
		expect((await run({ ...filters, cursor })).isError).toBe(true);
		expect((await run(filters)).content[0]?.text).toContain(query);
	});

	test("a same-id switch from a contact to the principal cannot publish a pending page", async () => {
		const h = await boot();
		const { context, run } = await room(h);
		await h.book.create({ title: query });
		const id = h.speaker.principalId;
		await h.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES ('contact',${id},${id},'cli')`;
		const contact = await h.identity.resolve({
			provider: "contact",
			subject: id,
			legacyId: id,
			name: "Ada",
		});
		expect(contact).toMatchObject({ id, principalId: id, tier: "owner" });
		context.speaker = () => contact;
		observe(h, (book) => {
			const read = book.listPage;
			if (!read) throw new Error("missing paging");
			book.listPage = async (input) => {
				const result = await read(input);
				context.speaker = () => h.speaker;
				return result;
			};
		});
		expect((await run(filters)).isError).toBe(true);
	});

	test("no list fallback or publication after cancellation or a speaker change during a read", async () => {
		const h = await boot();
		const { context, run } = await room(h);
		await h.book.create({ title: query });
		let mode: "cancelled" | "switched" | "missing" = "cancelled";
		observe(h, (book) => {
			const read = book.listPage;
			if (!read) throw new Error("missing paging");
			if (mode === "missing") delete book.listPage;
			if (mode === "switched")
				book.listPage = async (input) => {
					const result = await read(input);
					context.speaker = () => ({ ...h.speaker, id: "replacement" });
					return result;
				};
		});
		for (mode of ["cancelled", "switched", "missing"] as const) {
			context.speaker = () => h.speaker;
			const denied = await run(
				filters,
				mode === "cancelled" ? AbortSignal.abort() : undefined,
			);
			expect(denied.isError).toBe(true);
			expect(JSON.stringify(denied)).not.toContain(query);
		}
	});
});
