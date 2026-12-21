import { AsyncLocalStorage } from "node:async_hooks";
import type { SQL, TransactionSQL } from "bun";
import { taskApprovalQueue } from "../../agents/task-approvals.ts";
import { campaignTools } from "../../domain/campaign-tools.ts";
import { ConfigError } from "../../domain/errors.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-store.ts";
import type {
	ManagedAccess,
	ManagedAdmission,
	ManagedCall,
	ManagedCheck,
	ManagedRef,
	ManagedSource,
} from "../../plugin-api/managed-approvals.ts";
import type { LedgerHost } from "./access.ts";
import {
	lockOrigin,
	type TaskLocation,
	taskScope,
} from "./approval-origins.ts";
import type { TaskLedger } from "./ledger.ts";

/** A surface can narrow, never replace, the task manager's grant. Recheck the
 * actual session and any required work-source access in the given transaction. */
export interface TaskApprovalPolicy {
	tools: readonly string[];
	authorize(
		tx: TransactionSQL,
		admission: ManagedAdmission,
		task: Readonly<TaskLocation & { draftSource?: string }>,
	): Promise<
		| (Pick<ManagedAccess, "actor" | "read" | "decide" | "stop" | "current"> & {
				/** A linked account, or null for a server-authenticated principal without one. */
				identity: IdentityRef | null;
		  })
		| undefined
	>;
}

interface Lookup extends ManagedRef {
	admission: ManagedAdmission;
	location?: TaskLocation;
}

/** A single ledger in preflight. The runtime rechecks its own actor, audience,
 * history, active tool selection and target in addition to these source locks. */
export function registerTaskApprovals(
	sql: SQL,
	host: LedgerHost,
	ledger: TaskLedger,
	policy: TaskApprovalPolicy,
) {
	const { runtime, team, directory } = host.server;
	const api = runtime.managedApprovals;
	const queue = taskApprovalQueue(team.taskConversation);
	if (
		!api ||
		!queue ||
		!runtime.hasHeldActions ||
		!team.teamId ||
		typeof policy.authorize !== "function"
	)
		throw new ConfigError(
			"Task approvals require the guarded task queue, managed runtime and a surface authorization policy.",
		);
	const authorize = policy.authorize.bind(policy);
	const reads = new AsyncLocalStorage<Lookup>();
	function currentCall(call: ManagedCall) {
		const scope = taskScope(call);
		if (!scope || !queue?.selected(call)) return;
		const agent = directory.agent(scope.agent);
		if (agent?.status !== "active") return;
		return () => directory.agent(scope.agent) === agent && queue.selected(call);
	}
	const originalTeam = team.teamId;
	const sameBook = () => team.teamId === originalTeam;
	api.occasion("standing", async (tx, call, purpose) => {
		const evidence = ["receipt", "stop", "control"].includes(purpose);
		const current = evidence ? sameBook : currentCall(call);
		if (
			!call.occasion ||
			!current ||
			!(await lockOrigin(tx, host, call, evidence ? "evidence" : "spend"))
		)
			return;
		return { current };
	});
	const source: ManagedSource = {
		name: "task",
		version: 1,
		tools: policy.tools,
		resolve(call) {
			const scope = taskScope(call);
			if (!scope || !sameBook()) return;
			// The unguessable proof addresses one immutable admission, including
			// its revision, assignment, definition, campaign and any timing.
			return {
				generation: JSON.stringify([
					team.teamId,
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
		},
		async waiting(tx, call) {
			const current = currentCall(call);
			return !!current && !!(await lockOrigin(tx, host, call)) && current();
		},
		async check(tx, call, event: ManagedCheck) {
			const { kind, admission, key } = event;
			// Even after the task closes, the exact approved invocation is still
			// stoppable. A stale, unspent card cannot acquire a new control.
			const evidence =
				event.receipt ||
				((kind === "stop" || kind === "control") && !!event.decisionRequestId);
			const current = evidence ? sameBook : currentCall(call);
			if (!current) return;
			if (kind !== "publish" && !admission) return;
			if (admission && admission.principalId !== call.speaker.principalId)
				return;
			// The occasion verifier distinguishes an open read from a receipt.
			const origin = await lockOrigin(
				tx,
				host,
				call,
				evidence ? "evidence" : "live",
			);
			if (!origin || !current()) return;
			if (kind === "publish") return { current };
			if (!admission || !key) return;
			const { location, draftSource } = origin;
			const access = await authorize(
				tx,
				admission,
				structuredClone({ ...location, draftSource }),
			);
			const actor = access?.actor;
			if (
				!access ||
				!actor ||
				actor.tier !== "owner" ||
				actor.principalId !== location.owner ||
				actor.id !== admission.identity ||
				access.read !== true ||
				access.identity === undefined ||
				!(await lockOwner(tx, location.owner, access.identity ?? undefined))
			)
				return;
			if (kind === "dispatch" || kind === "effect") {
				if (!event.requestId || event.requestId !== event.decisionRequestId)
					return;
				const [claimed] = await tx`SELECT 1 FROM ledger_approval_receipts
					WHERE conversation_id=${location.conversationId} AND proof=${call.proof}
					AND occurrence=${call.occurrence} AND request_id=${event.requestId}`;
				if (!claimed) return;
			}
			const lookup = reads.getStore();
			if (
				kind === "read" &&
				lookup &&
				lookup.admission === admission &&
				lookup.ref === key.ref &&
				lookup.generation === key.generation
			)
				lookup.location = location;
			return {
				actor,
				read: true,
				decide: access.decide === true,
				stop: access.stop === true,
				current: () => current() && access.current() === true,
			};
		},
		async enqueue(call, requestId, signal, run, admission) {
			if (!admission?.current()) return;
			const veto = () => signal.aborted || !admission.current();
			const origin = await sql.begin((tx) => lockOrigin(tx, host, call));
			if (!origin || veto()) return;
			const manager = ledger.forOwner({
				...call.speaker,
				identity: origin.login,
			});
			await queue.enqueue(
				call,
				manager,
				requestId,
				{
					version: origin.version,
					resume: false,
					requireUnclosed: true,
					decision: { proof: call.proof, occurrence: call.occurrence, signal },
					// Re-enters this source's locked origin and surface checks, with
					// the original runtime-issued admission, not the initiating speaker.
					checkSession: admission.recheck,
					async recheck() {
						signal.throwIfAborted();
					},
					veto,
				},
				run,
			);
		},
	};
	campaignTools.sources.set(source, ledger);
	host.approvalProducer = api.register(source);
	// The locator comes from the same locked read as the card. A receipt is
	// never looked up by title, room, current knight, or the last task turn.
	ledger.approval = async (admission, { ref, generation }) => {
		const lookup: Lookup = { admission, ref, generation };
		const card = await reads.run(lookup, () => api.read(admission, ref));
		if (
			card?.source === "task" &&
			card.generation === generation &&
			lookup.location &&
			admission.current()
		)
			return { ...lookup.location, card };
	};
}
