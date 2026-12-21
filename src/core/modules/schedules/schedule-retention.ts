import type { SQL, TransactionSQL } from "bun";
import type { ScheduledOutcome } from "../../contract/channels.ts";
import type { Logger } from "../../kernel/log.ts";

const KEEP_MS = 30 * 86_400_000;
const PROOFS = 128;
const OPERATIONS = 512;
const START = "00000000-0000-0000-0000-000000000000";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

interface Snapshot {
	id: string;
	fired: Date;
	snapshot: string;
}
interface Candidate {
	id: string;
	snapshot: string;
	through: string;
}

// Only a new turn that has never entered publication may discard a skip
// immediately. An old bare digest cannot attest to that.
export const dispatchSnapshot = (digest: string) =>
	JSON.stringify({ digest, unpublished: true });

/** Missing settlement protects live turns, old proofs and crashes between
 * dispatch and return, even on another host. */
function candidate(
	{ id, snapshot, fired }: Snapshot,
	cutoff: number,
): Candidate | undefined {
	if (!snapshot.startsWith("{")) return;
	try {
		const value: unknown = JSON.parse(snapshot);
		if (
			!value ||
			typeof value !== "object" ||
			"pinned" in value ||
			!("digest" in value) ||
			typeof value.digest !== "string" ||
			!/^[a-f0-9]{64}$/.test(value.digest) ||
			!("settledAt" in value) ||
			typeof value.settledAt !== "number" ||
			!Number.isSafeInteger(value.settledAt) ||
			!(value.settledAt >= fired.getTime()) ||
			!(
				value.settledAt <= cutoff ||
				("skipped" in value && value.skipped === true)
			)
		)
			return;
		const through = "through" in value ? value.through : START;
		if (typeof through === "string" && uuid.test(through))
			return { id, snapshot, through };
	} catch {
		// An unreadable snapshot cannot prove completion.
	}
}

/** The publisher holds this proof FOR UPDATE through the ledger insert. A new
 * random ref may sort behind an earlier scan. Rewind in that same transaction;
 * a rollback restores the old cursor, and a pinned proof needs no more scans. */
export async function rewindPublication(
	tx: TransactionSQL,
	id: string,
	snapshot: string,
) {
	if (snapshot.includes('"unpublished"'))
		await tx`UPDATE schedule_occurrences SET snapshot=snapshot::jsonb ->> 'digest' WHERE id=${id}`;
	else if (snapshot.includes('"through"'))
		await tx`UPDATE schedule_occurrences SET snapshot=(snapshot::jsonb - 'through')::text WHERE id=${id}`;
}

/** Read one primary-key page. The ledger writes canonical JSON, with kind before
 * proof. Match every such locator, including in an otherwise damaged binding;
 * an extra match can only retain a proof. Return no tool arguments or messages. */
async function references(tx: TransactionSQL, through: string) {
	const page: { ref: string; proofs: string[] }[] = await tx`
		SELECT ref, ARRAY(SELECT part[1] FROM regexp_matches(binding,
			'"occasion"\\s*:\\s*[{]\\s*"kind"\\s*:\\s*"schedule"\\s*,\\s*"proof"\\s*:\\s*"([a-f0-9-]{36})"', 'g') part) AS proofs
		FROM (SELECT ref,binding FROM approval_operations WHERE ref > ${through} ORDER BY ref LIMIT ${OPERATIONS}) batch
		ORDER BY ref`;
	return {
		pinned: new Set(page.flatMap(({ proofs }) => proofs)),
		through: page.length === OPERATIONS ? page.at(-1)?.ref : undefined,
	};
}

/** Only the schedule snapshot carries settlement metadata. The exact origin
 * bytes used for original-reply verification must not change after dispatch. */
export class ScheduleRetention {
	#after = START;
	constructor(
		private readonly sql: SQL,
		private readonly logger: Logger,
		private readonly now: () => Date = () => new Date(),
	) {}

	async settle(id: string, digest: string, outcome: ScheduledOutcome) {
		try {
			if (
				outcome.status !== "ran" &&
				outcome.status !== "failed" &&
				outcome.status !== "skipped"
			)
				return;
			const skipped = outcome.status === "skipped";
			const unpublished = dispatchSnapshot(digest);
			if (skipped) {
				const [discarded] = await this.sql`DELETE FROM schedule_occurrences
					WHERE id=${id} AND snapshot=${unpublished} RETURNING id`;
				if (discarded) return;
			}
			const snapshot = JSON.stringify({
				digest,
				settledAt: this.now().getTime(),
				...(skipped && { skipped }),
			});
			const [marked] = await this
				.sql`UPDATE schedule_occurrences SET snapshot=${snapshot}
				WHERE id=${id} AND snapshot IN (${digest},${unpublished}) RETURNING id`;
			// A skip normally leaves no occasion. A late refusal must not orphan
			// committed siblings. If interrupted, the ordinary sweep can retry.
			if (marked && skipped)
				await this.#check([{ id, snapshot, through: START }]);
		} catch (err) {
			this.logger.warn({ err }, "schedule proof settlement not recorded");
		}
	}

	async sweep(now: Date) {
		try {
			const page: Snapshot[] = await this
				.sql`SELECT id,fired,snapshot FROM schedule_occurrences
				WHERE id > ${this.#after} ORDER BY id LIMIT ${PROOFS}`;
			this.#after = page.length < PROOFS ? START : (page.at(-1)?.id ?? START);
			const cutoff = now.getTime() - KEEP_MS;
			const pending = page
				.map((row) => candidate(row, cutoff))
				.filter((row) => row !== undefined);
			if (pending.length) await this.#check(pending);
		} catch (err) {
			this.logger.warn({ err }, "schedule proofs not swept");
		}
	}

	async #check(pending: Candidate[]) {
		await this.sql.begin(async (tx) => {
			await tx`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;
			await tx`SET LOCAL lock_timeout = '1s'`;
			// Skip current readers. A publisher or peer sweep may also have
			// committed a new cursor since the unlocked page read.
			const locked: Pick<Snapshot, "id" | "snapshot">[] =
				await tx`SELECT id,snapshot FROM schedule_occurrences
				WHERE id IN ${tx(pending.map(({ id }) => id))} FOR UPDATE SKIP LOCKED`;
			const current = new Map(locked.map(({ id, snapshot }) => [id, snapshot]));
			const ready = pending.filter(
				({ id, snapshot }) => current.get(id) === snapshot,
			);
			if (!ready.length) return;
			// Finish a partial search before starting another one. Read the ledger
			// in a fresh statement after the lock, never in the lock's snapshot.
			const through = ready.reduce(
				(last, row) => (row.through > last ? row.through : last),
				START,
			);
			const page = await references(tx, through);
			const keep: string[] = [],
				rest: string[] = [];
			for (const row of ready) {
				if (page.pinned.has(row.id)) keep.push(row.id);
				else if (row.through === through) rest.push(row.id);
			}
			// Even terminal receipts require the occurrence. The ledger never
			// drops a binding, and reissue copies it, so this pin is permanent.
			if (keep.length)
				await tx`UPDATE schedule_occurrences SET snapshot=((snapshot::jsonb - 'through') || '{"pinned":true}'::jsonb)::text WHERE id IN ${tx(keep)}`;
			if (!rest.length) return;
			if (page.through)
				await tx`UPDATE schedule_occurrences SET snapshot=(snapshot::jsonb || jsonb_build_object('through', ${page.through}::text))::text WHERE id IN ${tx(rest)}`;
			else await tx`DELETE FROM schedule_occurrences WHERE id IN ${tx(rest)}`;
		});
	}
}
