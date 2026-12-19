import type { SQL, TransactionSQL } from "bun";
import { taskChannel } from "../../domain/task-channel.ts";
import type { Logger } from "../../kernel/log.ts";
import type { Service } from "../../plugin-api/plugin.ts";
import type { Book, LedgerHost } from "./access.ts";
import { project } from "./status-store.ts";

/** Only follow a revision settled by the opted-in history writer. Never replace
 * a successor's lease, a legacy wait, a failure or a reassigned status card. */
export async function reconcileApprovals(
	tx: TransactionSQL,
	host: LedgerHost,
	book: Book,
	taskId?: string,
) {
	const { runtime } = host.server;
	if (!host.approvalProducer || !runtime.hasHeldActions) return false;
	const candidates: { id: string; task: string }[] =
		await tx`SELECT o.conversation_id AS id,o.task_id AS task
		FROM ledger_approval_origins o JOIN ledger_status_cards c USING (conversation_id)
		WHERE o.team=${book.team} AND o.owner_id=${book.owner} AND o.waiting_revision=c.revision
		AND (${taskId ?? null}::text IS NULL OR o.task_id=${taskId ?? null})
		AND c.status IN ('waiting','idle') AND c.lease IS NULL ORDER BY o.task_id,o.conversation_id`;
	let changed = false;
	for (const { id, task } of candidates) {
		const [locked] =
			await tx`SELECT 1 FROM ledger_tasks WHERE team_id=${book.team} AND owner_id=${book.owner}
			AND id=${task} AND status='open' FOR UPDATE`;
		if (!locked) continue;
		const [card] =
			await tx`SELECT c.status, c.revision, o.proof FROM ledger_status_cards c
			JOIN ledger_approval_origins o USING (conversation_id) WHERE c.conversation_id=${id}
			AND o.waiting_revision=c.revision AND c.lease IS NULL AND c.status IN ('waiting','idle')`;
		if (!card) continue;
		const status = (await runtime.hasHeldActions(taskChannel(id), tx))
			? "waiting"
			: "idle";
		if (
			status === card.status ||
			(await project(tx, book, id, { kind: "approvals", status })) !== "changed"
		)
			continue;
		await tx`UPDATE ledger_approval_origins SET waiting_revision=waiting_revision+1
			WHERE proof=${card.proof} AND waiting_revision=${card.revision}`;
		changed = true;
	}
	return changed;
}

/** Invalidation hints are content-free. Publish only to books whose own
 * projection changed. Reads and the archive check also reconcile missed hints. */
export function approvalStatus(
	sql: SQL,
	host: LedgerHost,
	publish: (book: Book) => Promise<unknown>,
	logger: Logger,
): Service {
	let unsubscribe: (() => void) | undefined;
	let pending: Promise<void> | undefined;
	let dirty = false;
	async function reconcile() {
		while (dirty) {
			dirty = false;
			const rows: Book[] =
				await sql`SELECT DISTINCT team,owner_id AS owner FROM ledger_approval_origins
				WHERE team=${host.server.team.teamId ?? ""} AND waiting_revision IS NOT NULL`;
			for (const book of rows) {
				if (await sql.begin((tx) => reconcileApprovals(tx, host, book)))
					await publish(book);
			}
		}
	}
	function refresh() {
		dirty = true;
		pending ??= reconcile()
			.catch(() => logger.warn("task approval status refresh failed"))
			.finally(() => {
				pending = undefined;
				if (dirty) refresh();
			});
	}
	return {
		name: "task-approval-status",
		start() {
			unsubscribe = host.server.runtime.managedApprovals?.watch(refresh);
		},
		async stop() {
			unsubscribe?.();
			while (pending) await pending;
		},
	};
}
