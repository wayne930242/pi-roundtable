import type { TransactionSQL } from "bun";
import { type TaskLedger, TaskLedgerError } from "pi-roundtable";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { HttpError } from "./api-http.ts";
import { missing } from "./task-http.ts";
import type { PageAccess } from "./task-pages.ts";
import type { WorkWitness } from "./work-witness.ts";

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
	const login = sessionCheck(admission);
	let source: WorkWitness | undefined;
	const veto = () =>
		access.veto() || request.signal.aborted || !!source?.veto();
	const recheck = async () => {
		if (request.method === "POST" || request.method === "DELETE") {
			source = await access.recheck(() => drafts.sessionSource(taskId));
			if (source) await drafts.confirm(source);
		} else await drafts.checkTask(taskId, access);
		if (veto()) throw missing();
	};
	// Pin the proof from this read, not a replacement resolved after waiting
	// for the task. Independent branches have no source to lock.
	const checkSession = async (tx: TransactionSQL) =>
		(await login(tx)) && (!source || (await source.lock(tx)));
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

type OwnerSpeaker = NonNullable<Parameters<TaskLedger["forOwner"]>[0]>;

/** The owner who signed in, as the very login he came with. */
export const ownerSpeaker = ({
	actor,
	visitor: { speakerId, principal, tier },
}: Authenticated): OwnerSpeaker => ({
	id: speakerId,
	principalId: principal.id,
	name: principal.displayName,
	tier,
	...(actor && {
		identity: { provider: actor.provider, subject: actor.subject },
	}),
});

/** The tasks of the owner who signed in, for the very login he came with. */
export const ownerBook = (ledger: TaskLedger, admission: Authenticated) =>
	ledger.forOwner(ownerSpeaker(admission));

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
