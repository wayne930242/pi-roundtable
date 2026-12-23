import type { TransactionSQL } from "bun";
import type {
	BackgroundTurn,
	ConversationPort,
	ScheduledOutcome,
} from "../../contract/channels.ts";
import type { SurfacePort } from "../../contract/surface.ts";
import { ScheduleError } from "../../domain/errors.ts";
import type { IdentityService } from "../../identity/identity-service.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { Logger } from "../../kernel/log.ts";
import type {
	ManagedApprovals,
	ManagedCall,
} from "../../plugin-api/managed-approvals.ts";
import { pinSchedule, speakerOf } from "../../routing/background-speaker.ts";
import { keepWithdrawal } from "../../routing/withdrawal.ts";
import { CONFIRMATION_TTL_MS } from "../../runtime/extensions/held-calls.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import type { PrecheckFinding } from "./prechecks.ts";
import { revisionOf } from "./schedule-occurrences.ts";
import { digest } from "./schedule-plan.ts";
import {
	dispatchSnapshot,
	rewindPublication,
	ScheduleRetention,
} from "./schedule-retention.ts";
import {
	type PgScheduleStore,
	type Schedule,
	scheduleDatabase,
} from "./schedule-store.ts";
import { scheduledTurn } from "./scheduled-turn-text.ts";

export interface FiringOptions {
	store: PgScheduleStore;
	api: Pick<ManagedApprovals, "occasion">;
	principals: Pick<IdentityService, "speakerFor">;
	principalOf(id: string): Promise<string | undefined>;
	conversations: Pick<ConversationPort, "background" | "runsAs" | "target">;
	surfaces: Pick<SurfacePort, "approvals">;
}
interface Bound {
	speaker: Speaker;
	current(): Promise<boolean>;
	run(finding?: PrecheckFinding): Promise<ScheduledOutcome>;
}
interface Origin
	extends Pick<
		BackgroundTurn,
		"turnId" | "tier" | "author" | "channel" | "target"
	> {
	speaker: Speaker;
	claim: string;
	proof: string;
	originalReply?: true;
}
interface ReplyProof {
	origin: string;
	approval: NonNullable<BackgroundTurn["approval"]>;
	expiresAt: number;
	timer: ReturnType<typeof setTimeout>;
}
interface Occurrence {
	schedule_id: number | string;
	definition_id: string;
	consumed: boolean;
	origin: string;
	snapshot: string;
}
const same = (a: Speaker, b: Speaker) =>
	a.id === b.id && a.principalId === b.principalId && a.tier === b.tier;
const denied = { skipped: "the scheduled approval could not be verified" };

/** Restartable claims need only the durable locator for their refusal check. */
const verificationOnly = {
	begin(): never {
		throw new ScheduleError("a consumed schedule cannot be replayed");
	},
};

export class ScheduleFirings {
	readonly #options: FiringOptions;
	readonly #replies = new Map<string, ReplyProof>();
	readonly retention: ScheduleRetention;
	constructor(
		options: FiringOptions,
		private readonly stopped: AbortSignal,
		logger: Logger,
		now?: () => Date,
	) {
		this.#options = options;
		this.retention = new ScheduleRetention(
			scheduleDatabase(options.store),
			logger,
			now,
		);
		stopped.addEventListener(
			"abort",
			() => {
				for (const reply of this.#replies.values()) clearTimeout(reply.timer);
				this.#replies.clear();
			},
			{ once: true },
		);
		options.api.occasion("schedule", async (tx, call, purpose) => {
			try {
				return await this.#verify(tx, call, purpose);
			} catch {
				return undefined;
			}
		});
	}
	/** Only the actual row returned by the atomic claim enters the precheck. Unsupported
	 * destinations can remain ordinary only before any surface has supplied a binding. */
	async claim(due: Schedule, next: Date | undefined, now: Date) {
		if (!revisionOf(due)) return;
		const schedule = await this.#options.store.take(due, next, now);
		if (!schedule) return;
		const id = crypto.randomUUID();
		return {
			schedule,
			prepare: async () => {
				try {
					return await this.#prepare(schedule, new Date(now), id, !next);
				} catch {
					return denied;
				}
			},
		};
	}
	async #prepare(
		schedule: Schedule,
		now: Date,
		id: string,
		consumed: boolean,
	): Promise<Bound | { skipped: string } | undefined> {
		const { store, principalOf, principals, conversations, surfaces } =
			this.#options;
		if (schedule.target !== PERSONAL_TARGET.name) return;
		const revision = revisionOf(schedule);
		if (!revision || !conversations.target(schedule.target)) return denied;
		const resolve = async () =>
			(await principalOf(schedule.createdById)) ?? schedule.createdById;
		const principal = await resolve();
		const turn = scheduledTurn(schedule, now, principal);
		const checked = await speakerOf(turn, principals);
		if ("skipped" in checked) return checked;
		const { speaker } = checked;
		if (speaker.principalId !== principal || principal === SYSTEM_PRINCIPAL)
			return denied;
		const { channel, target, author, tier } = turn;
		const turnId = `${turn.turnId}-${id}`;
		const occasion = Object.freeze({ kind: "schedule" as const, proof: id });
		const binding = surfaces.approvals?.({
			kind: "schedule",
			channel,
			speaker: { ...speaker },
			turnId,
			occasion,
		});
		if (binding === undefined) return;
		const { proof, producer, originalReply } = binding;
		const validate = binding.validateSchedule;
		if (
			!proof.trim() ||
			typeof producer.begin !== "function" ||
			(originalReply && !validate)
		)
			return denied;
		const approval = Object.freeze({
			proof,
			producer,
			occasion,
			...(originalReply ? { originalReply } : {}),
			...(validate ? { validateSchedule: validate } : {}),
		});
		const sql = scheduleDatabase(store);
		const route = pinSchedule(approval, speaker, async () => {
			if (validate && (await validate.call(binding)) !== true) return false;
			if (
				!consumed &&
				!(await store.versions.witness(sql, schedule.id, revision))
			)
				return false;
			return (
				(await resolve()) === principal &&
				!!conversations.target(target) &&
				!this.stopped.aborted
			);
		});
		const bound = { ...turn, turnId, approval };
		const admission = await conversations.runsAs(bound);
		if ("skipped" in admission) return admission;
		const claim = route.name();
		if (!claim || !route.current() || !same(speaker, admission.speaker))
			return denied;
		const origin: Origin = {
			claim,
			channel,
			target,
			author,
			tier,
			turnId,
			speaker,
			proof,
			...(originalReply ? { originalReply } : {}),
		};
		return {
			speaker,
			current: async () => {
				const runs = await conversations.runsAs(bound);
				return (
					"speaker" in runs &&
					same(speaker, runs.speaker) &&
					route.current() &&
					!this.stopped.aborted
				);
			},
			run: async (finding) => {
				const delivery = keepWithdrawal(schedule, {
					...scheduledTurn(schedule, now, principal, finding),
					turnId,
					approval,
				});
				// The unique insert also fences a second dispatch.
				const recorded = JSON.stringify(origin);
				const snapshot = digest(schedule);
				await sql`INSERT INTO schedule_occurrences (id,schedule_id,definition_id,due,fired,consumed,snapshot,origin,finding)
					VALUES (${id},${schedule.id},${revision},${schedule.nextRun},${now},${consumed},${dispatchSnapshot(snapshot)},${recorded},${digest(finding ?? {})})`;
				const result = await this.#dispatch(delivery, recorded);
				await this.retention.settle(id, snapshot, result);
				return result;
			},
		};
	}
	#reply(id: string) {
		const reply = this.#replies.get(id);
		if (reply && Date.now() >= reply.expiresAt) {
			clearTimeout(reply.timer);
			this.#replies.delete(id);
			return;
		}
		return reply;
	}
	/** Publication and automatic checks can run inside background(). Retain the registration,
	 * not the delivery fence (which captures the live schedule). Bound even a stalled turn. */
	async #dispatch(
		turn: BackgroundTurn,
		origin: string,
	): Promise<ScheduledOutcome> {
		const { conversations } = this.#options;
		const { approval } = turn;
		if (!approval?.originalReply) return conversations.background(turn);
		if (this.stopped.aborted)
			return { status: "skipped", reason: denied.skipped };
		const id = approval.occasion.proof;
		const timer = setTimeout(
			() => this.#replies.delete(id),
			CONFIRMATION_TTL_MS,
		);
		timer.unref();
		this.#replies.set(id, {
			origin,
			approval: { ...approval },
			timer,
			expiresAt: Date.now() + CONFIRMATION_TTL_MS,
		});
		try {
			const result = await conversations.background(turn);
			if (result.status === "skipped") {
				clearTimeout(timer);
				this.#replies.delete(id);
			}
			return result;
		} finally {
			// The last sibling may have been held just before return. Only settlement
			// moves this cleanup deadline; each hold keeps its own runtime expiry.
			const reply = this.#reply(id);
			if (reply) {
				reply.expiresAt = Date.now() + CONFIRMATION_TTL_MS;
				reply.timer.refresh();
			}
		}
	}
	async #verify(
		tx: TransactionSQL,
		call: ManagedCall,
		purpose: Parameters<Parameters<ManagedApprovals["occasion"]>[1]>[2],
	) {
		const { occasion } = call;
		if (
			occasion?.kind !== "schedule" ||
			call.provenance ||
			call.agent?.task ||
			call.agent?.group ||
			call.session !== (call.agent?.session ?? call.channel)
		)
			return;
		const publishing = purpose === "publish" || purpose === "reissue";
		const [row]: Occurrence[] =
			await tx`SELECT schedule_id,definition_id,consumed,origin,snapshot FROM schedule_occurrences
			WHERE id=${occasion.proof} AND finding IS NOT NULL ${publishing ? tx`FOR UPDATE` : tx`FOR SHARE`}`;
		if (!row) return;
		const { proof, speaker, claim, originalReply, ...turn } = JSON.parse(
			row.origin,
		) as Origin;
		if (
			call.turnId !== turn.turnId ||
			call.channel !== turn.channel ||
			call.proof !== proof ||
			!same(speaker, call.speaker) ||
			speaker.principalId === SYSTEM_PRINCIPAL
		)
			return;
		// Control is about this occurrence, not permission to spend it. The source still
		// has to prove read and Stop rights; a revoked schedule must not disable Stop.
		const original = { current: () => true };
		if (purpose === "control" || purpose === "stop" || purpose === "receipt")
			return original;
		const reply = this.#reply(occasion.proof);
		if (reply ? reply.origin !== row.origin : originalReply) return;
		const { store, conversations, principalOf } = this.#options;
		const guard = row.consumed
			? original
			: await store.versions.witness(
					tx,
					Number(row.schedule_id),
					row.definition_id,
				);
		if (!guard || !conversations.target(turn.target)) return;
		const creator = turn.author.id;
		if (((await principalOf(creator)) ?? creator) !== speaker.principalId)
			return;
		const current = () =>
			guard.current() &&
			(!originalReply || this.#reply(occasion.proof)?.origin === row.origin);
		// A fresh router fence for each check: the claim recognizes its exact registration,
		// but only the source revalidates the destination on this transaction.
		const approval = reply
			? Object.freeze({ ...reply.approval })
			: {
					proof,
					producer: verificationOnly,
					occasion: { kind: "schedule" as const, proof: occasion.proof },
				};
		// Only runsAs may use this probe. A captured refusal input cannot dispatch a turn.
		let unused = true;
		const route = pinSchedule(approval, speaker, async () => {
			if (!unused) return false;
			unused = false;
			return current();
		});
		const runs = await conversations.runsAs({ ...turn, text: "", approval });
		if (
			"speaker" in runs &&
			same(speaker, runs.speaker) &&
			route.name() === claim
		) {
			if (publishing) await rewindPublication(tx, occasion.proof, row.snapshot);
			return {
				current: () =>
					current() && route.current() && !!conversations.target(turn.target),
			};
		}
	}
}
