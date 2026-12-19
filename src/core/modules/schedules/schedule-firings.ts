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
import type {
	ManagedApprovals,
	ManagedCall,
} from "../../plugin-api/managed-approvals.ts";
import { pinSchedule, speakerOf } from "../../routing/background-speaker.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import { scheduledTurn } from "../background/background-turns.ts";
import type { PrecheckFinding } from "./prechecks.ts";
import { revisionOf } from "./schedule-occurrences.ts";
import { digest } from "./schedule-plan.ts";
import {
	type PgScheduleStore,
	type Schedule,
	scheduleDatabase,
} from "./schedule-store.ts";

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
}
interface Occurrence {
	schedule_id: number | string;
	definition_id: string;
	consumed: boolean;
	origin: string;
}
const same = (a: Speaker, b: Speaker) =>
	a.id === b.id && a.principalId === b.principalId && a.tier === b.tier;
const denied = { skipped: "the scheduled approval could not be verified" };

/** A verifier can check the owning claim's refusal but can never begin a second turn. The
 * source separately proves current surface admission and delivery identity under this lock. */
const verificationOnly = {
	begin(): never {
		throw new ScheduleError("a consumed schedule cannot be replayed");
	},
};

export class ScheduleFirings {
	readonly #options: FiringOptions;
	constructor(
		options: FiringOptions,
		private readonly stopped: AbortSignal,
	) {
		this.#options = options;
		options.api.occasion("schedule", async (tx, call, purpose) => {
			try {
				return await this.#verify(
					tx,
					call,
					purpose === "control" || purpose === "stop" || purpose === "receipt",
				);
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
		};
		return {
			speaker,
			run: async (finding) => {
				const delivery = {
					...scheduledTurn(schedule, now, principal, finding),
					turnId,
					approval,
				};
				// A skip has no occasion. The unique insert also fences a second dispatch.
				await sql`INSERT INTO schedule_occurrences (id,schedule_id,definition_id,due,fired,consumed,snapshot,origin,finding)
					VALUES (${id},${schedule.id},${revision},${schedule.nextRun},${now},${consumed},${digest(schedule)},${JSON.stringify(origin)},${digest(finding ?? {})})`;
				const result = await conversations.background(delivery);
				if (result.status === "skipped")
					await sql`DELETE FROM schedule_occurrences WHERE id=${id}`;
				return result;
			},
		};
	}
	async #verify(tx: TransactionSQL, call: ManagedCall, control: boolean) {
		const { occasion } = call;
		if (
			occasion?.kind !== "schedule" ||
			call.provenance ||
			call.agent?.task ||
			call.agent?.group ||
			call.session !== (call.agent?.session ?? call.channel)
		)
			return;
		const [row]: Occurrence[] =
			await tx`SELECT schedule_id,definition_id,consumed,origin FROM schedule_occurrences
			WHERE id=${occasion.proof} AND finding IS NOT NULL FOR SHARE`;
		if (!row) return;
		const { proof, speaker, claim, ...turn } = JSON.parse(row.origin) as Origin;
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
		if (control) return original;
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
		const approval = {
			proof,
			producer: verificationOnly,
			occasion: { kind: "schedule" as const, proof: occasion.proof },
		};
		const route = pinSchedule(approval, speaker, async () => guard.current());
		const runs = await conversations.runsAs({ ...turn, text: "", approval });
		if (
			"speaker" in runs &&
			same(speaker, runs.speaker) &&
			route.name() === claim
		)
			return {
				current: () =>
					guard.current() &&
					route.current() &&
					!!conversations.target(turn.target),
			};
	}
}
