import { expect, test } from "bun:test";
import { taskLedger } from "../../builtin/task-ledger.ts";
import { nested, openPool, runMigrations } from "../../db/migrations.ts";
import { describeDb, requireDatabase } from "../../testing/database.ts";

describeDb("task inbox dispatch index", () => {
	for (const upgrade of [false, true]) {
		test(`${upgrade ? "existing" : "fresh"} ledger indexes spent receipts once`, async () => {
			const pool = openPool(requireDatabase());
			try {
				await pool.begin(async (tx) => {
					const schema = `inbox_${crypto.randomUUID().replaceAll("-", "")}`;
					await tx`CREATE SCHEMA ${tx(schema)}`;
					await tx`SET LOCAL search_path TO ${tx(schema)}`;
					const plugin = taskLedger();
					const name = "task-inbox-dispatched";
					const id = `${plugin.name}/${name}`;
					const sql = nested(tx);
					if (upgrade) {
						const migrations = plugin.migrations?.filter(
							(m) => m.name !== name,
						);
						const old = await runMigrations(sql, [
							{ name: plugin.name, migrations },
						]);
						expect(old.applied).toContain("task-ledger/task-inbox");
					}
					const first = await runMigrations(sql, [plugin]);
					if (upgrade) expect(first.applied).toEqual([id]);
					else expect(first.applied).toContain(id);
					const repeat = await runMigrations(sql, [plugin]);
					expect(repeat.applied).toEqual([]);
					expect(repeat.skipped).toContain(id);
					const [index] = await tx`SELECT indexdef FROM pg_indexes
						WHERE schemaname=${schema} AND tablename='ledger_task_inbox'
						AND indexname='ledger_task_inbox_dispatched'`;
					expect(index?.indexdef).toContain(
						"(dispatched) WHERE (dispatched IS NOT NULL)",
					);
					await tx`DROP SCHEMA ${tx(schema)} CASCADE`;
				});
			} finally {
				await pool.close();
			}
		});
	}
});
