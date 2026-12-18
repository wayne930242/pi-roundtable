import type { TransactionSQL } from "bun";
import { TaskLedgerError } from "pi-roundtable";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { HttpError } from "./api-http.ts";
import { missing } from "./task-http.ts";
import type { PageAccess } from "./task-pages.ts";

/** A task source and its surface login can both change during a ledger call.
 * Only the source read can be retried, never the operation itself. */
export function ownerTask(
	request: Request,
	admission: Authenticated,
	access: PageAccess,
	origin: string,
	taskId: string,
) {
	const from = request.headers.get("origin");
	if ((request.method !== "GET" || from !== null) && from !== origin)
		throw new HttpError(403, "Foreign origin.");
	const drafts = access.handoffs();
	const veto = () => access.veto() || request.signal.aborted;
	const recheck = async () => {
		await access.recheck(() => drafts.requireTask(taskId));
		if (veto()) throw missing();
	};
	const checkSession = sessionCheck(admission);
	const deliver = async <T>(run: () => Promise<T>, expires = Infinity) => {
		await recheck();
		if (veto() || expires <= Date.now()) throw missing();
		let result: T;
		try {
			result = await run();
		} catch (error) {
			// The console otherwise relays some plugin and agent errors verbatim.
			if (!(error instanceof TaskLedgerError)) throw missing();
			await recheck();
			throw error;
		}
		await recheck();
		if (veto() || expires <= Date.now()) throw missing();
		return json(result);
	};
	return { drafts, deliver, guard: { taskId, recheck, veto, checkSession } };
}

/** Serialize a cross-host logout with the ledger operation after the task lock. */
export function sessionCheck({ session, actor, visitor }: Authenticated) {
	return async (tx: TransactionSQL) => {
		if (!session) return true;
		if (!actor) return false;
		const [live] =
			await tx`SELECT 1 FROM web_sessions WHERE id_hash=${Buffer.from(session, "hex")}
			AND principal_id=${visitor.principal.id} AND expires_at>clock_timestamp()
			AND actor->>'provider'=${actor.provider} AND actor->>'subject'=${actor.subject} FOR SHARE`;
		return !!live;
	};
}
