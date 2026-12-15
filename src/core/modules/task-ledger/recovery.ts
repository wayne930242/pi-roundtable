import type { SQL, TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Book, LedgerHost } from "./access.ts";
import { managerSession } from "./reads.ts";
import { exited } from "./runner.ts";
import { activeStatuses } from "./status-flow.ts";
import { project } from "./status-store.ts";

interface Observation extends Book {
	id: string;
	task: string;
	agent: string;
	assignment: number;
	generation: string;
	lease: string;
	scope: string;
	pid: number;
}

/** Never take a write lock on account of a live or unknown runner. In particular
 * a status read can itself come from the turn currently holding the task lock. */
export async function lostRuns(sql: SQL, team: string, owner?: string) {
	const rows: Observation[] = await sql`
		SELECT e.team_id AS team, e.owner_id AS owner, e.conversation_id AS id, e.task_id AS task,
			e.session_agent AS agent, e.assignment_version AS assignment, t.assignee_generation AS generation,
			c.lease, c.runner_scope AS scope, c.runner_pid AS pid
		FROM ledger_status_cards c JOIN ledger_events e USING (conversation_id)
		JOIN ledger_tasks t ON t.team_id = e.team_id AND t.owner_id = e.owner_id AND t.id = e.task_id
		WHERE e.team_id = ${team} AND (${owner ?? null}::text IS NULL OR e.owner_id = ${owner ?? null})
			AND t.status = 'open' AND t.assignment_version = e.assignment_version AND t.assignee = e.session_agent
			AND c.status IN ${sql([...activeStatuses])} AND c.runner_lease = c.lease
			AND c.runner_pid <> ${process.pid} AND c.runner_scope IS NOT NULL`;
	return rows.filter(({ scope, pid }) => exited(scope, pid));
}

async function recoverOne(
	tx: TransactionSQL,
	host: LedgerHost,
	seen: Observation,
	identity?: IdentityRef,
) {
	const { team, owner, id, lease, scope, pid } = seen;
	const actor = { team, owner, manager: true, agent: null } as const;
	const row = await managerSession(tx, host, actor, id, "write");
	if (
		!row ||
		row.id !== seen.task ||
		row.session_agent !== seen.agent ||
		row.assignment_version !== seen.assignment ||
		row.assignee_generation !== seen.generation ||
		!(await lockOwner(tx, owner, identity))
	)
		return false;
	// A new statement after the task and definition locks sees any publisher we
	// waited behind. The public revision alone misses running-to-running takeover.
	const [current] = await tx`SELECT 1 FROM ledger_status_cards
		WHERE conversation_id = ${id} AND lease = ${lease} AND runner_lease = lease
			AND runner_scope = ${scope} AND runner_pid = ${pid} AND status IN ${tx([...activeStatuses])}
		FOR UPDATE`;
	if (!current || !exited(scope, pid)) return false;
	return (await project(tx, actor, id, { kind: "exit", lease })) === "changed";
}

export function runnerRecovery(
	sql: SQL,
	host: LedgerHost,
	publish: (book: Book) => Promise<unknown>,
) {
	const { team } = host.server;
	async function recover(runs: Observation[], identity?: IdentityRef) {
		for (const seen of runs) {
			if (
				seen.team !== (team.teamId ?? team.guildId) ||
				seen.owner === SYSTEM_PRINCIPAL ||
				(await host.identity.tierOf(seen.owner)) !== "owner"
			)
				continue;
			const changed = await sql.begin((tx) =>
				recoverOne(tx, host, seen, identity),
			);
			if (changed) await publish({ team: seen.team, owner: seen.owner });
		}
	}
	return {
		recover,
		async start() {
			const id = team.teamId ?? team.guildId;
			if (id) await recover(await lostRuns(sql, id));
		},
	};
}
