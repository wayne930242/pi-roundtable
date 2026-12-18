import { afterEach, expect, test } from "bun:test";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { taskHistoryWriter } from "../../domain/task-history.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import type { TaskSession, TaskSummary } from "./ledger.ts";

const query = "match_%";
const control = "stable";
const file = (name: string) => ({ name, data: new Uint8Array([42]) });
const ids = (tasks: TaskSummary[]) => tasks.map((row) => row.id);
type Host = Awaited<ReturnType<typeof draftHost>>;
const hosts: Host[] = [];

async function fixture() {
	const h = await draftHost(crypto.randomUUID());
	hosts.push(h);
	const home = agentRoomKey("app", "guide");
	const book = h.ledger.forTurn({
		speaker: h.speaker,
		channel: home,
		agent: { session: home, home, name: "guide" },
	});
	const paging = book.listPage;
	if (!paging) throw new Error("no task paging");
	const list: NonNullable<typeof paging> = paging;
	async function session(title: string) {
		const task = await h.book.change(
			await h.book.create({ title, assignee: "scout" }),
			{ kind: "newSession" },
		);
		const link = task.sessions[0];
		if (!link) throw new Error("no session");
		return link;
	}
	async function append(link: TaskSession, text: string, filename?: string) {
		const write = taskHistoryWriter(h.book);
		if (!write) throw new Error("no history writer");
		const reply = await write({
			session: link,
			principalId: h.speaker.principalId,
			channel: `agenttask:${link.conversationId}`,
			turnId: crypto.randomUUID(),
			role: "user",
			text: "request",
		});
		await reply({ ok: true, text, files: filename ? [file(filename)] : [] });
	}
	const c = await session(control);
	const b = await session("middle");
	await append(b, "original");
	async function begin() {
		const a = await h.book.create({ title: `${query} ${control}` });
		const first = async (query: string) => {
			const filters = { query, previews: true, limit: 1 };
			const page = await list(filters);
			expect(ids(page.tasks)).toEqual([a.id]);
			if (!page.more) throw new Error("missing original hit");
			return () => list({ ...filters, cursor: page.cursor });
		};
		const hits = await first(query);
		// The control always matches A,C by title. It isolates previews from a new hit on B.
		const previews = await first(control);
		const original = (await book.list({ query, previews: true }))[1];
		expect(original?.id).toBe(c.taskId);
		if (!original) throw new Error("missing original C");
		return async (latest: {
			text: string;
			count: number;
			fileName?: string;
		}) => {
			const filters = { query, previews: true, limit: 3 };
			const fresh = await list(filters);
			expect(ids(fresh.tasks)).toEqual([a.id, b.taskId, c.taskId]);
			expect(fresh.tasks[2]?.sessions[0]?.preview).toMatchObject(latest);
			expect(await book.list(filters)).toEqual(fresh.tasks);
			const expected = { tasks: [original], more: false as const };
			expect({ hits: await hits(), previews: await previews() }).toEqual({
				hits: expected,
				previews: expected,
			});
		};
	}
	return { b, c, append, begin, sql: h.sql };
}

describeDb("task pages use the first history snapshot", () => {
	afterEach(async () => {
		for (const h of hosts.splice(0)) await h.stop();
	});
	for (const match of ["message", "filename"]) {
		test(`a new ${match} hit between A and C and a new last reply on C wait for refresh`, async () => {
			const { b, c, append, begin } = await fixture();
			const hit = (link: TaskSession) =>
				match === "message"
					? append(link, query, "old.txt")
					: append(link, "answer", `${query}.txt`);
			await hit(c);
			const verify = await begin();
			await hit(b);
			await append(c, "new answer", "new.txt");
			await verify({ count: 4, text: "new answer", fileName: "new.txt" });
		});

		test(`an earlier uncommitted ${match} cannot enter the hit list or preview`, async () => {
			const { b, c, append, begin, sql } = await fixture();
			await append(c, query);
			const verify = await sql.begin(async (tx) => {
				for (const link of [b, c]) {
					if (match === "message")
						await tx`INSERT INTO ledger_messages (id,conversation_id,turn_id,open_version,role,body)
							VALUES (${crypto.randomUUID()},${link.conversationId},${crypto.randomUUID()},2,'user',${`late ${query}`})`;
					// Attach to an already visible message so fencing only the message cannot pass.
					else
						await tx`INSERT INTO ledger_result_files (id,message_id,slot,name,data)
							SELECT ${crypto.randomUUID()},id,0,${`${query}.txt`},'x' FROM ledger_messages
							WHERE conversation_id=${link.conversationId} AND role='assistant'`;
				}
				// A commits on a different connection, advancing xmax past this pending writer.
				return begin();
			});
			await verify(
				match === "message"
					? { count: 3, text: `late ${query}` }
					: { count: 2, text: query, fileName: `${query}.txt` },
			);
		});
	}
});
