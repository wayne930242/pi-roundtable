import { expect, test } from "bun:test";
import { SQL } from "bun";
import type {
	HistoryBarrier,
	HistoryHost,
} from "../../agents/task-run-history.test.ts";
import { requireDatabase } from "../database.ts";

interface Fixture {
	h: HistoryHost;
	session: Awaited<ReturnType<HistoryHost["start"]>>;
	barrier(): HistoryBarrier;
}

/** Hold a reader across the last write lock. Revocation commits after the ordinary
 * identity checks, so a pre-lock cache hit cannot authorize either effect. */
export function taskIdentityCases(current: () => Fixture) {
	for (const effect of ["dispatch", "stop"]) {
		for (const revoke of ["disable", "demote", "unlink"]) {
			test(`locked identity: ${revoke} before ${effect} prevents the effect`, async () => {
				const {
					h,
					session: { task, handle },
					barrier,
				} = current();
				const sql = new SQL(requireDatabase());
				const owner = h.speaker.principalId;
				const model = barrier();
				const gate = barrier();
				const effects: string[] = [];
				const { startRun } = h.book;
				let lock: Promise<unknown> | undefined;
				let pid: number | undefined;
				const block = async () => {
					lock = sql.begin(async (tx) => {
						const [row] =
							await tx`SELECT pg_backend_pid() AS pid FROM ledger_tasks WHERE id=${task.id} FOR SHARE`;
						pid = row.pid;
						await gate.pause();
					});
					await gate.reached(lock);
				};
				if (effect === "dispatch")
					h.book.startRun = async (id) => {
						const lease = await startRun(id);
						await block();
						return lease;
					};
				h.answer(async () => {
					if (effect === "stop") await model.pause();
					else effects.push("dispatch");
					return { ok: true, text: "reply" };
				});
				h.server.runtime.stop = () => {
					effects.push("stop");
					return true;
				};
				const requestId = crypto.randomUUID();
				const sending = handle.run("old", undefined, undefined, requestId);
				let stopping: Promise<boolean> | undefined;
				try {
					if (effect === "stop") {
						await model.reached(sending);
						await block();
						stopping = handle.stopRequest?.(requestId);
					} else await gate.reached(sending);
					const deadline = Date.now() + 4000;
					for (;;) {
						const [waiting] =
							await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${pid ?? -1} = ANY(pg_blocking_pids(pid)) AND query LIKE '%FOR UPDATE OF t%'`;
						if (waiting) break;
						if (Date.now() > deadline)
							throw new Error("the decision never waited for the task lock");
						await Bun.sleep(10);
					}
					if (revoke === "disable")
						await sql`UPDATE principals SET disabled_at=now() WHERE id=${owner}`;
					else if (revoke === "demote")
						await sql`DELETE FROM principal_roles WHERE principal_id=${owner} AND role='owner'`;
					else
						await sql`DELETE FROM principal_identities WHERE principal_id=${owner} AND provider='task-test'`;
					gate.resume();
					await Promise.allSettled([stopping ?? sending]);
					expect(effects).toEqual([]);
				} finally {
					gate.resume();
					model.resume();
					await Promise.allSettled([lock, stopping, sending]);
					await sql.close();
				}
			}, 15_000);
		}
	}
}
