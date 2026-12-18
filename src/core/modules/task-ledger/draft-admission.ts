import type { SQL, TransactionSQL } from "bun";
import { TaskLedgerError, type TaskSession } from "./ledger.ts";
import { exited, runnerScope } from "./runner.ts";
import type { ScheduledOpening } from "./standing-dispatch.ts";

/** Private to the one view starting this draft. Never copy the lease to work.initial. */
export interface Opening
	extends Pick<TaskSession, "conversationId" | "assignmentVersion"> {
	lease: string;
	again: boolean;
	confirmStandingOnce?: string;
	checkSession?(tx: TransactionSQL): Promise<boolean>;
	/** The repeat handoff recorded on this link during reservation. */
	repeatDocument?: string;
	/** Explicit owner message for a new outing, never a handoff confirmation. */
	from?: string;
	scheduled?: ScheduledOpening;
	admitted(): void;
	released(): void;
}

// A draft can be visible before its invocation reaches the queue. Protect this interval
// through the locked dispatch decision, not through inference. Use database time across
// hosts; no pool connection or transaction stays open during a login check.
const lifetime = 60;

export function draftOpening(
	sql: SQL,
	assignmentVersion: number,
	again: boolean,
	scheduled?: ScheduledOpening,
): Opening & AsyncDisposable {
	const lease = crypto.randomUUID();
	let timer: ReturnType<typeof setInterval> | undefined;
	let renewing: Promise<unknown> | undefined;
	function renew() {
		// A missed refresh is not permission to dispatch after a takeover.
		renewing ??= sql`UPDATE ledger_turn_requests
			SET opening_until = clock_timestamp() + make_interval(secs => ${lifetime})
			WHERE lease = ${lease} AND opening_until IS NOT NULL`
			.catch(() => undefined)
			.finally(() => {
				renewing = undefined;
			});
	}
	return {
		conversationId: crypto.randomUUID(),
		assignmentVersion,
		again,
		scheduled,
		lease,
		admitted() {
			timer = setInterval(renew, (lifetime * 1000) / 3);
		},
		released() {
			clearInterval(timer);
			timer = undefined;
		},
		async [Symbol.asyncDispose]() {
			clearInterval(timer);
			await renewing;
			// Recheck can fail even before enqueue, including after account revocation.
			// Release only this private reservation, never the spent request id.
			if (timer !== undefined)
				await sql`UPDATE ledger_turn_requests SET pending = false, opening_until = NULL
					WHERE lease = ${lease} AND opening_until IS NOT NULL`;
		},
	};
}

export async function protectRequest(tx: TransactionSQL, lease: string) {
	await tx`UPDATE ledger_turn_requests SET opening_scope = ${runnerScope()}, opening_pid = ${process.pid},
		opening_until = clock_timestamp() + make_interval(secs => ${lifetime}) WHERE lease = ${lease}`;
}

/** Called under the task lock, before admitting speech or publishing a direct lease.
 * A proven local process exit needs no timeout. A remote crash leaves a bounded fence.
 * Revoke the old lease in the same transaction so a delayed opener cannot dispatch. */
export async function checkOpening(tx: TransactionSQL, id: string) {
	const [opening]: {
		lease: string;
		scope: string | null;
		pid: number;
		live: boolean;
	}[] = await tx`
		SELECT lease, opening_scope AS scope, opening_pid AS pid, opening_until > clock_timestamp() AS live
		FROM ledger_turn_requests WHERE conversation_id = ${id} AND opening_until IS NOT NULL FOR UPDATE`;
	if (!opening) return;
	if (opening.live && !(opening.scope && exited(opening.scope, opening.pid)))
		throw new TaskLedgerError("conflict");
	await tx`UPDATE ledger_turn_requests SET pending = false, opening_until = NULL WHERE lease = ${opening.lease}`;
}
