import { expect, test } from "bun:test";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import { AGENTS, IDENTITY } from "../../plugin-api/services.ts";
import { describeDb } from "../../testing/database.ts";
import { testHost } from "../../testing/test-host.ts";
import type { Actor, LedgerHost } from "./access.ts";
import { history } from "./history-reads.ts";
import type { TaskHistoryRange } from "./ledger-history.ts";

const MESSAGES = 3000;
const PAGE = 25;

describeDb("what a page of a long task conversation costs", () => {
	test("a page reads its own messages from the index, from either end and from the middle", async () => {
		const host = await testHost({
			discord: false,
			config: {
				team: { id: crypto.randomUUID() },
				access: { owners: [{ name: "Ada", principal: "ada" }] },
				coordinator: "scribe",
				agents: ["scout", "scribe"].map((name) => ({
					name,
					displayName: name,
					prompt: "private prompt",
				})),
			},
			plugins: [
				taskLedger(),
				{
					name: "desk",
					setup: () => ({
						surfaces: [
							{
								surface: "desk",
								agentRooms: true,
								agentRoomsOwnersOnly: true,
								start: async () => undefined,
								sendReply: async () => undefined,
							},
						],
					}),
				},
			],
		});
		try {
			const { services } = host.context;
			const { directory } = services.get(AGENTS);
			const deadline = Date.now() + 3000;
			while (!directory.agent("scout") && Date.now() < deadline)
				await Bun.sleep(10);
			const sql = host.context.database();
			const speaker = await services.get(IDENTITY).speakerFor("ada");
			const book = services.get(TASK_LEDGER).forOwner(speaker);
			const task = await book.change(await book.create({ assignee: "scout" }), {
				kind: "newSession",
			});
			const id = task.sessions[0]?.conversationId;
			if (!id) throw new Error("no conversation");
			await sql`INSERT INTO ledger_messages (id, conversation_id, turn_id, open_version, role, body)
				SELECT ${id} || ':' || n, ${id}, 't' || n, 1, 'user', 'message ' || n
				FROM generate_series(1, ${MESSAGES}) n ORDER BY n`;
			await sql`ANALYZE ledger_messages`;
			const [owner] =
				await sql`SELECT team_id, owner_id FROM ledger_tasks WHERE id=${task.id}`;
			const actor = {
				manager: true,
				agent: null,
				team: owner.team_id,
				owner: owner.owner_id,
			} as unknown as Actor;
			const ledger = {
				server: { directory: {} },
			} as unknown as LedgerHost;
			const at = (n: number) => `${id}:${n}`;
			for (const [range, first, last] of [
				[{ latest: true }, MESSAGES - PAGE + 1, MESSAGES],
				[{ before: at(1500) }, 1500 - PAGE, 1499],
				[{}, 1, PAGE],
				[{ after: at(1500) }, 1501, 1500 + PAGE],
			] as [TaskHistoryRange, number, number][])
				await sql.begin(async (tx) => {
					const page = await history(tx, ledger, actor, id, range);
					expect(page?.messages).toHaveLength(PAGE);
					expect(page?.messages[0]?.id).toBe(at(first));
					expect(page?.messages.at(-1)?.id).toBe(at(last));
					const [read] =
						await tx`SELECT (seq_tup_read + idx_tup_fetch)::int AS rows
						FROM pg_stat_xact_user_tables WHERE relname = 'ledger_messages'`;
					expect(read.rows).toBeLessThan(4 * PAGE);
				});
		} finally {
			await host.stop();
		}
	});
});
