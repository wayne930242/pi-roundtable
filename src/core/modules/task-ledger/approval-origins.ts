import type { TransactionSQL } from "bun";
import type { Migration } from "../../db/migrations.ts";
import { taskChannel } from "../../domain/task-channel.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import {
	type IdentityRef,
	SYSTEM_PRINCIPAL,
} from "../../identity/principal-store.ts";
import type {
	ManagedApprovals,
	ManagedCall,
	ManagedRef,
} from "../../plugin-api/managed-approvals.ts";
import { ApprovalOperationStore } from "../../runtime/approval-operation-store.ts";
import { validRequestId } from "../../runtime/approval-record.ts";
import {
	type HoldBinding,
	managedSource,
} from "../../runtime/managed-record.ts";
import type { Actor, Book, LedgerHost } from "./access.ts";
import { TaskLedgerError } from "./ledger.ts";
import {
	admittedBranch,
	type LiveLink,
	managerSession,
	type TaskRow,
} from "./reads.ts";
import { checkTiming, type ScheduledOpening } from "./standing-dispatch.ts";

/** A ledger admission is not an approval. The runtime owns the one decision and
 * result, including declines, cancellations and unknown outcomes. The receipt
 * joins that decision request to its original turn without adding a message. */
export const approvalOriginsMigration: Migration = {
	name: "task-approval-origins",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS ledger_approval_origins (
			proof uuid PRIMARY KEY, turn_id text NOT NULL UNIQUE,
			conversation_id text NOT NULL, request_id uuid NOT NULL,
			team text NOT NULL, owner_id text NOT NULL, task_id text NOT NULL,
			version integer NOT NULL, assignment_version integer NOT NULL,
			agent text NOT NULL, birth text NOT NULL, speaker text NOT NULL,
			login jsonb, campaign uuid, timing text, slot integer, due_at timestamptz,
			waiting_revision integer,
			CHECK ((timing IS NULL AND slot IS NULL AND due_at IS NULL) OR
				(timing IS NOT NULL AND slot IS NOT NULL AND due_at IS NOT NULL AND campaign IS NOT NULL)),
			UNIQUE (conversation_id, request_id), UNIQUE (conversation_id, proof),
			FOREIGN KEY (conversation_id, request_id) REFERENCES ledger_turn_requests (conversation_id, request_id)
		)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_approval_waits ON ledger_approval_origins
			(team,owner_id,task_id,conversation_id) WHERE waiting_revision IS NOT NULL`;
		await sql`CREATE TABLE IF NOT EXISTS ledger_approval_receipts (
			conversation_id text NOT NULL, request_id uuid PRIMARY KEY,
			proof uuid NOT NULL, occurrence text NOT NULL,
			FOREIGN KEY (conversation_id, request_id) REFERENCES ledger_turn_requests (conversation_id, request_id),
			FOREIGN KEY (conversation_id, proof) REFERENCES ledger_approval_origins (conversation_id, proof)
		)`;
	},
};

export type Producer = ReturnType<ManagedApprovals["register"]>;

/** Called after the actual opening (if any), while the task lock still protects
 * the revision. A later human turn on a scheduled conversation is not a firing. */
export async function startOrigin(
	tx: TransactionSQL,
	producer: Producer,
	actor: Actor,
	row: LiveLink,
	requestId: string,
	turnId: string,
	speaker: string,
	login?: IdentityRef,
	timing?: ScheduledOpening,
) {
	const proof = crypto.randomUUID();
	const id = row.conversation_id;
	// A host without a producer may have committed the edit. Prove it under
	// the task lock before this turn consults any reservation.
	await retireEditedApprovals(tx, actor, row.id, [id]);
	const [inserted] = await tx`INSERT INTO ledger_approval_origins
		(proof, turn_id, conversation_id, request_id, team, owner_id, task_id, version,
		assignment_version, agent, birth, speaker, login, campaign, timing, slot, due_at)
		SELECT ${proof}, ${turnId}, ${id}, ${requestId}, ${actor.team}, ${actor.owner}, ${row.id}, ${row.version},
		${row.assignment_version}, ${row.session_agent}, ${row.assignee_generation}, ${speaker}, ${login ?? null}::jsonb,
		c.request_id, ${timing?.request ?? null}, ${timing?.slot ?? null}, ${timing?.due ?? null}
		FROM ledger_messages m LEFT JOIN ledger_campaigns c USING (conversation_id)
		WHERE m.conversation_id=${id} AND m.turn_id=${turnId} AND m.role <> 'assistant'
		AND (c.request_id IS NOT NULL)=${row.campaign_enabled} RETURNING proof`;
	if (!inserted) throw new TaskLedgerError("denied");
	return producer.begin({
		turnId,
		proof,
		...(timing && { occasion: { kind: "standing", proof } }),
	});
}

export function taskScope(call: ManagedCall) {
	const { agent, speaker, conversation } = call;
	const scope = agent?.task;
	if (
		!scope ||
		agent.group !== undefined ||
		agent.home !== agent.session ||
		agent.session !== call.session ||
		call.session !== call.channel ||
		call.channel !== taskChannel(scope.conversationId) ||
		speaker.tier !== "owner" ||
		speaker.principalId === SYSTEM_PRINCIPAL ||
		(conversation.visibility === "private" &&
			conversation.principalId !== speaker.principalId) ||
		(call.occasion &&
			(call.occasion.kind !== "standing" ||
				call.occasion.proof !== call.proof ||
				call.provenance !== "handoff"))
	)
		return;
	return { ...scope, owner: speaker.principalId, agent: agent.name };
}

export function taskBinding(team: string, call: ManagedCall) {
	const scope = taskScope(call);
	if (!scope) return;
	return {
		generation: JSON.stringify([
			team,
			scope.owner,
			scope.taskId,
			scope.conversationId,
			scope.agent,
			call.turnId,
			call.proof,
		]),
		policy: "owner-book:1",
		requesterPrincipalId: scope.owner,
		rebind: true,
	};
}

const operations = new ApprovalOperationStore(managedSource);

/** Match the first revoking revision after this admission, not just any
 * later edit. A closed campaign, replaced agent or disabled firing can also
 * have revoked the grant while its operation still looks open. */
async function edited(
	tx: TransactionSQL,
	book: Book,
	taskId: string,
	{ scope, origin, audience, payload }: HoldBinding,
) {
	const { call, proof } = payload;
	const task = call.agent?.task;
	if (
		payload.source !== "task" ||
		payload.version !== 1 ||
		!task ||
		task.taskId !== taskId ||
		!validRequestId(task.conversationId) ||
		!validRequestId(call.proof) ||
		call.speaker.principalId !== book.owner ||
		scope.id !== call.session ||
		origin.channel !== call.channel ||
		origin.turn !== call.turnId ||
		origin.requester !== book.owner ||
		origin.speaker !== call.speaker.id ||
		origin.presenter !== call.agent?.name
	)
		return false;
	const binding = taskBinding(book.team, call);
	if (
		!binding ||
		scope.generation !== binding.generation ||
		proof.generation !== binding.generation ||
		proof.requesterPrincipalId !== book.owner ||
		proof.policy !== binding.policy ||
		audience.policy !== binding.policy ||
		!proof.rebind
	)
		return false;
	const [prior] =
		await tx`SELECT o.turn_id, o.agent, o.speaker FROM ledger_approval_origins o
		JOIN ledger_events link ON link.conversation_id=o.conversation_id AND link.task_id=o.task_id
			AND link.team_id=o.team AND link.owner_id=o.owner_id AND link.assignment_version=o.assignment_version
			AND link.session_agent=o.agent AND link.version<=o.version
		JOIN ledger_tasks t ON t.team_id=o.team AND t.owner_id=o.owner_id AND t.id=o.task_id
			AND t.assignment_version=o.assignment_version AND t.assignee=o.agent AND t.assignee_generation=o.birth
		JOIN agents a ON a.guild_id=o.team AND a.name=o.agent AND extract(epoch FROM a.created_at)::text=o.birth
		JOIN LATERAL (
			SELECT e.assignment_version, e.change->>'kind' AS kind FROM ledger_events e
			WHERE e.team_id=o.team AND e.owner_id=o.owner_id AND e.task_id=o.task_id AND e.version>o.version
			AND (e.change->>'kind' IN ('progress','newSession')) IS NOT TRUE
			ORDER BY e.version LIMIT 1
		) revoked ON revoked.assignment_version=o.assignment_version AND revoked.kind='edit'
		WHERE o.team=${book.team} AND o.owner_id=${book.owner} AND o.task_id=${taskId}
		AND o.conversation_id=${task.conversationId} AND o.proof=${call.proof}
		AND NOT EXISTS (SELECT 1 FROM ledger_campaign_closings x WHERE x.conversation_id=o.conversation_id)
		AND (o.timing IS NOT NULL)=${!!call.occasion}
		AND (o.timing IS NULL OR EXISTS (SELECT 1 FROM ledger_standing_schedules s
			WHERE s.request_id=o.timing AND s.slot=o.slot AND NOT s.paused AND NOT s.removed))
		FOR SHARE OF a`;
	return (
		prior?.turn_id === call.turnId &&
		prior.agent === call.agent?.name &&
		prior.speaker === call.speaker.id
	);
}

export function retireEditedApprovals(
	tx: TransactionSQL,
	book: Book,
	taskId: string,
	conversations: string[],
) {
	return operations.retirePendingByTaskEdit(
		tx,
		conversations.map(taskChannel),
		(binding) => edited(tx, book, taskId, binding),
	);
}

/** Retiring an unspent card must not turn it into a readable receipt. */
export function retiredByEdit(tx: TransactionSQL, key: ManagedRef) {
	return operations.retiredByTaskEdit(tx, key);
}

export interface TaskLocation {
	team: string;
	owner: string;
	taskId: string;
	conversationId: string;
	assignmentVersion: number;
	agent: string;
	turnId: string;
	standing?: { slot: number; due: Date };
}

/** A receipt and Stop of an approved invocation need the immutable origin in
 * the authenticated owner's book, not permission to start another effect.
 * Only a live grant may publish, decide or dispatch. Read closing and revision
 * events in a new statement after acquiring the same lock as task writers. */
export async function lockOrigin(
	tx: TransactionSQL,
	host: LedgerHost,
	call: ManagedCall,
	purpose: "spend" | "live" | "evidence" = "spend",
) {
	const scope = taskScope(call);
	const server = host.server.team;
	const team = server.teamId ?? server.guildId;
	if (!scope || !team) return;
	const { owner, taskId, conversationId: id, agent } = scope;
	const actor: Actor = { team, owner, agent: null, manager: true };
	const evidence = purpose === "evidence";
	let row: TaskRow;
	if (evidence) {
		const [book]: TaskRow[] =
			await tx`SELECT * FROM ledger_tasks WHERE team_id=${team}
			AND owner_id=${owner} AND id=${taskId} FOR UPDATE`;
		if (!book) return;
		row = book;
	} else {
		const live = await managerSession(tx, host, actor, id, "write");
		if (live?.id !== taskId || live.session_agent !== agent) return;
		row = live;
	}
	const [origin]: {
		assignment: number;
		login: IdentityRef | null;
		timing: string | null;
		slot: number;
		due: Date;
	}[] = await tx`
		SELECT o.login,o.timing,o.slot,o.due_at AS due,o.assignment_version AS assignment FROM ledger_approval_origins o
		JOIN ledger_events link ON link.conversation_id=o.conversation_id AND link.task_id=o.task_id
			AND link.team_id=o.team AND link.owner_id=o.owner_id AND link.assignment_version=o.assignment_version
			AND link.session_agent=o.agent AND link.campaign_enabled=(o.campaign IS NOT NULL)
		JOIN ledger_messages m ON m.conversation_id=o.conversation_id AND m.turn_id=o.turn_id AND m.role=${call.provenance ?? "user"}
		JOIN ledger_messages a ON a.conversation_id=m.conversation_id AND a.turn_id=m.turn_id AND a.role='assistant'
		LEFT JOIN ledger_campaigns c ON c.conversation_id=o.conversation_id
		WHERE o.proof=${call.proof} AND o.turn_id=${call.turnId} AND o.conversation_id=${id}
		AND o.team=${team} AND o.owner_id=${owner} AND o.task_id=${taskId} AND o.agent=${agent}
		AND o.speaker=${call.speaker.id} AND o.campaign IS NOT DISTINCT FROM c.request_id
		AND (${evidence} OR (o.birth=${row.assignee_generation} AND o.assignment_version=${row.assignment_version}
			AND o.version<=${row.version} AND NOT EXISTS (SELECT 1 FROM ledger_events e
				WHERE e.team_id=o.team AND e.owner_id=o.owner_id AND e.task_id=o.task_id AND e.version>o.version
				AND (e.change->>'kind' IN ('progress','newSession')) IS NOT TRUE)
			AND NOT EXISTS (SELECT 1 FROM ledger_campaign_closings x WHERE x.conversation_id=o.conversation_id)))
		AND (o.timing IS NOT NULL)=${!!call.occasion}
		AND (o.timing IS NULL OR (o.timing=${row.standing_request_id} AND o.campaign=o.request_id AND EXISTS (
			SELECT 1 FROM ledger_standing_dispatches f JOIN ledger_standing_schedules s USING(request_id,slot)
			JOIN ledger_standing_decisions d USING(request_id) JOIN ledger_standing_outings u USING(conversation_id,request_id)
			WHERE f.conversation_id=o.conversation_id AND f.request_id=o.timing AND f.slot=o.slot AND f.due_at=o.due_at
			AND d.status='confirmed' AND s.assignment_version=o.assignment_version
			AND o.request_id=(SELECT r.request_id FROM ledger_turn_requests r WHERE r.conversation_id=o.conversation_id ORDER BY r.admission LIMIT 1))))`;
	if (!origin || !(await lockOwner(tx, owner, origin.login ?? undefined)))
		return;
	if (origin.timing && purpose === "spend") {
		try {
			await checkTiming(tx, { request: origin.timing, slot: origin.slot });
		} catch (err) {
			if (err instanceof TaskLedgerError) return;
			throw err;
		}
	}
	const location: TaskLocation = {
		team,
		...scope,
		assignmentVersion: origin.assignment,
		turnId: call.turnId,
		...(origin.timing && { standing: { slot: origin.slot, due: origin.due } }),
	};
	// Match workScope: a confirmed standing outing can already have admitted
	// the branch even when there has been no manual opening on this link.
	let draftSource: string | undefined;
	if (!row.work?.initial && row.work?.source) {
		const [work] =
			await tx`SELECT ${admittedBranch(tx)} AS admitted FROM ledger_tasks t
			WHERE t.team_id=${team} AND t.owner_id=${owner} AND t.id=${taskId}`;
		if (!work) return;
		if (!work.admitted) draftSource = row.work.source;
	}
	return {
		location,
		version: row.version,
		login: origin.login ?? undefined,
		draftSource,
	};
}
