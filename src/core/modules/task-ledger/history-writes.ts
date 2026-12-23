import type { TransactionSQL } from "bun";
import type { ReplyFile, TurnResult } from "../../domain/conversation.ts";
import type {
	QueuedTaskRequest,
	TaskSettlement,
} from "../../domain/task-history.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import { copyReplyFiles, ReplyFileError } from "../../shared/reply-files.ts";
import type { Actor, LedgerHost } from "./access.ts";
import { type Arrival, checkArrival } from "./arrivals.ts";
import { checkUnclosed } from "./campaigns.ts";
import { text } from "./commands.ts";
import type { Opening } from "./draft-admission.ts";
import { TaskLedgerError } from "./ledger.ts";
import { managerSession } from "./reads.ts";
import { project } from "./status-store.ts";

interface Message {
	role: "user" | "handoff" | "assistant";
	body: string;
	files: ReplyFile[];
}

function body(value: string) {
	if (Buffer.byteLength(text(value)) > 1024 * 1024)
		throw new TaskLedgerError("invalid");
	return value;
}

function snapshot(files: ReplyFile[]): ReplyFile[] {
	if (!Array.isArray(files)) throw new TaskLedgerError("invalid");
	try {
		const copies = copyReplyFiles(files);
		for (const file of copies) text(file.name);
		return copies;
	} catch (error) {
		if (error instanceof ReplyFileError) throw new TaskLedgerError("invalid");
		throw error;
	}
}

/** Serialize only appends to the same conversation. A cursor must never pass an uncommitted
 * earlier message. Identical retries keep both the message id and the download ids. */
async function append(
	tx: TransactionSQL,
	conversationId: string,
	turnId: string,
	{ role, body, files }: Message,
) {
	// Reopening preserves the link and assignment, not permission to complete an old turn.
	// managerSession holds the task lock, so no change can advance this fence until commit.
	const [open]: { version: number }[] = await tx`
		SELECT coalesce((SELECT max(e.version) FROM ledger_events e
			WHERE e.team_id = s.team_id AND e.owner_id = s.owner_id AND e.task_id = s.task_id
			AND e.version > s.version AND e.change->>'kind' = 'reopen'), s.version) AS version
		FROM ledger_events s WHERE s.conversation_id = ${conversationId} FOR NO KEY UPDATE OF s`;
	if (!open) throw new TaskLedgerError("denied");
	const turn: {
		id: string;
		role: string;
		body: string;
		open_version: number;
	}[] = await tx`
		SELECT id, role, body, open_version FROM ledger_messages
		WHERE conversation_id = ${conversationId} AND turn_id = ${turnId}`;
	if (turn.some((m) => m.open_version !== open.version))
		throw new TaskLedgerError("denied");
	const reply = role === "assistant";
	if (reply && !turn.some((m) => m.role !== "assistant"))
		throw new TaskLedgerError("denied");
	const saved = turn.find((m) => (m.role === "assistant") === reply);
	if (saved) {
		if (saved.role !== role || saved.body !== body)
			throw new TaskLedgerError("conflict");
		const previous: ReplyFile[] = await tx`
			SELECT name, data FROM ledger_result_files WHERE message_id = ${saved.id} ORDER BY slot`;
		if (
			files.length !== previous.length ||
			files.some((file, index) => {
				const old = previous[index];
				return (
					!old ||
					old.name !== file.name ||
					Buffer.compare(old.data, file.data) !== 0
				);
			})
		)
			throw new TaskLedgerError("conflict");
		return;
	}
	const id = crypto.randomUUID();
	await tx`INSERT INTO ledger_messages (id, conversation_id, turn_id, open_version, role, body)
		VALUES (${id}, ${conversationId}, ${turnId}, ${open.version}, ${role}, ${body})`;
	for (const [slot, file] of files.entries()) {
		await tx`INSERT INTO ledger_result_files (id, message_id, slot, name, data)
			VALUES (${crypto.randomUUID()}, ${id}, ${slot}, ${file.name}, ${file.data})`;
	}
}

/** An inbox input is already durable, and an errand its caller's. Add its visible handoff only in the
 * transaction that spends it, never on an abandoned attempt before dispatch. */
export function appendArrival(
	tx: TransactionSQL,
	arrival: Arrival,
	turnId: string,
) {
	return append(tx, arrival.conversationId, turnId, {
		role: "handoff",
		body: arrival.message,
		files: [],
	});
}

/** Commit the visible request before inference. The completion closure cannot change its scope.
 * Both commits recheck the manager and lock the live assignment against archive or reassignment. */
export function historyWriter(
	host: LedgerHost,
	write: (
		operation: (
			tx: TransactionSQL,
			actor: Actor,
		) => Promise<{ result: undefined; changed: boolean }>,
	) => Promise<void>,
	leases: WeakMap<object, string>,
	opening?: Opening,
	identity?: IdentityRef,
	arrival?: Arrival,
) {
	return async ({
		principalId,
		channel,
		session,
		role,
		turnId,
		requireUnclosed,
		checkDraft,
		validate,
		text: input,
	}: QueuedTaskRequest) => {
		const { taskId, conversationId, assignmentVersion, agent } = session;
		if (
			(role !== "user" && role !== "handoff") ||
			!text(turnId).trim() ||
			turnId.length > 128
		)
			throw new TaskLedgerError("invalid");
		const save = (message: Message, settlement?: TaskSettlement) =>
			write(async (tx, actor) => {
				if (
					actor.owner !== principalId ||
					channel !== `agenttask:${text(conversationId)}`
				)
					throw new TaskLedgerError("denied");
				const row = await managerSession(
					tx,
					host,
					actor,
					conversationId,
					settlement ? "write" : "read",
				);
				if (
					!row ||
					row.id !== taskId ||
					row.session_agent !== agent ||
					row.assignment_version !== assignmentVersion ||
					(identity && !(await lockOwner(tx, actor.owner, identity)))
				)
					throw new TaskLedgerError("denied");
				if (
					message.role !== "assistant" &&
					checkDraft &&
					(await checkDraft(tx)) !== true
				)
					throw new TaskLedgerError("denied");
				if (
					requireUnclosed &&
					message.role !== "assistant" &&
					row.campaign_enabled
				)
					await checkUnclosed(tx, conversationId);
				// A cancelled first request may have no message. An empty history is never
				// permission to replay that confirmation through a legacy handoff route.
				const initial = row.work?.initial;
				if (arrival && message.role !== "assistant") {
					if (message.role !== "handoff" || message.body !== arrival.message)
						throw new TaskLedgerError("denied");
					await checkArrival(tx, arrival, row);
				} else if (
					message.role === "handoff" &&
					((row.work && row.standing_request_id) ||
						row.campaign_document !== null ||
						initial?.assignmentVersion === row.assignment_version)
				) {
					if (
						opening?.conversationId !== conversationId ||
						(opening.again
							? message.body !== row.campaign_document
							: initial?.conversationId !== conversationId ||
								message.body !== initial.document)
					)
						throw new TaskLedgerError("conflict");
					// Stop and this append share the task lock. A cancellation after the
					// queue check must not leave a message; publication still checks the lease.
					const [pending] = await tx`SELECT 1 FROM ledger_turn_requests
						WHERE lease = ${opening.lease} AND pending`;
					if (!pending) return { result: undefined, changed: false };
				}
				let changed = false;
				if (settlement) {
					const lease = leases.get(settlement.lease);
					if (!lease) throw new TaskLedgerError("denied");
					const outcome = await project(tx, actor, conversationId, {
						kind: "finish",
						lease,
						sequence: settlement.sequence,
						status: settlement.status,
					});
					if (outcome === "stale") throw new TaskLedgerError("denied");
					changed = outcome === "changed";
					// A later notification can reconcile only this exact settled wait.
					if (
						host.approvalProducer &&
						settlement.status === "waiting" &&
						!host.server.runtime.pendingConfirmation(channel)
					)
						await tx`UPDATE ledger_approval_origins o SET waiting_revision=c.revision
							FROM ledger_status_cards c WHERE c.conversation_id=${conversationId}
							AND o.conversation_id=c.conversation_id AND o.turn_id=${turnId}`;
				}
				if (!arrival || message.role === "assistant")
					await append(tx, conversationId, turnId, message);
				if (message.role !== "assistant") validate?.(row.version);
				return { result: undefined, changed };
			});
		await save({ role, body: body(input), files: [] });
		return async (result: TurnResult, settlement?: TaskSettlement) => {
			if (result.ok !== true) return;
			await save(
				{
					role: "assistant",
					body: body(result.text),
					files: snapshot(result.files ?? []),
				},
				settlement,
			);
		};
	};
}
