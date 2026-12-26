import type {
	BackgroundRunsAs,
	BackgroundTurn,
	ConversationPort,
	ScheduledOutcome,
} from "../../contract/channels.ts";
import type { ChannelKey } from "../../domain/conversation.ts";
import type { Logger } from "../../kernel/log.ts";
import { zonedStamp } from "../../kernel/time.ts";
import type { BackgroundTurns } from "../../plugin-api/services.ts";
import { DelegatedReport } from "../../routing/delegated-report.ts";
import { systemTurn } from "../../routing/system-turns.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import {
	type DelegationJob,
	type DelegationOutcome,
	delegatedTurnText,
	RESEARCH_HANDOFF,
} from "../delegation/delegator.ts";
import type { PrecheckFinding } from "../schedules/prechecks.ts";
import type { Schedule } from "../schedules/schedule-store.ts";
import { scheduledTurn } from "../schedules/scheduled-turn-text.ts";

/** Logged errors and untrusted reports are the host's own turns, never the sender's. */
export function systemReportTurn(
	author: { id: string; name: string },
	request: Pick<BackgroundTurn, "channel" | "text" | "turnId" | "cause">,
): BackgroundTurn {
	return systemTurn({
		cause: { kind: "report", name: author.name },
		...request,
		target: PERSONAL_TARGET.name,
		author,
		tier: "owner",
		report: true,
	});
}

export interface BackgroundTurnsOptions {
	conversations: Pick<ConversationPort, "background" | "runsAs">;
	/** Who a turn the process itself starts, such as a logged error's report, is written by. */
	system: { id: string; name: string };
	/**
	 * The principal a schedule's creator id stands for, such as the primary owner for 0.8's
	 * `remote-mcp`; without it, or when it knows none, the id is taken as the principal's.
	 */
	principalOf?: (id: string) => Promise<string | undefined>;
	logger: Logger;
}

/**
 * Turns nobody wrote, each answered in its channel by the claim that owns it: a due schedule's,
 * a delegated task's report, and the process's own logged error.
 */
export class ConversationBackgroundTurns implements BackgroundTurns {
	readonly #options: BackgroundTurnsOptions;

	constructor(options: BackgroundTurnsOptions) {
		this.#options = options;
	}

	/** A due schedule's turn, run as its creator's; with what its precheck found, when it has one. */
	async runScheduled(
		schedule: Schedule,
		firedAt: Date,
		finding?: PrecheckFinding,
	): Promise<ScheduledOutcome> {
		return this.#options.conversations.background(
			await this.#scheduled(schedule, firedAt, finding),
		);
	}

	/** Who a due schedule's turn would run as now, checked as the turn is. */
	async runsAs(schedule: Schedule): Promise<BackgroundRunsAs> {
		return this.#options.conversations.runsAs(
			await this.#scheduled(schedule, new Date()),
		);
	}

	/** A due schedule's turn, by its creator: the principal their id stands for, at the schedule's tier. */
	async #scheduled(
		schedule: Schedule,
		firedAt: Date,
		finding?: PrecheckFinding,
	): Promise<BackgroundTurn> {
		const { createdById } = schedule;
		const principalId =
			(await this.#options.principalOf?.(createdById)) ?? createdById;
		return scheduledTurn(schedule, firedAt, principalId, finding);
	}

	/** A delegated task's report, answered in its channel under the same rules as a schedule. */
	async runDelegated(
		job: DelegationJob,
		result: DelegationOutcome,
		provenance?: typeof RESEARCH_HANDOFF,
	): Promise<void> {
		const handoff = provenance === RESEARCH_HANDOFF;
		const turn: BackgroundTurn = {
			channel: job.channel,
			target: job.target,
			author: {
				principalId: job.author.principalId,
				id: job.author.id,
				name: job.author.name,
			},
			tier: job.author.tier,
			turnId: `delegate-${job.id}-${job.startedAt.getTime()}`,
			text: delegatedTurnText(job, result, zonedStamp(job.startedAt)),
			...(handoff && { provenance: "handoff" }),
			...(job.helperHandoff && { helperHandoff: true }),
			report: true,
			cause: { kind: "report", name: job.title },
		};
		const outcome = await this.#options.conversations.background(
			handoff && result.ok ? DelegatedReport.create(turn, result.report) : turn,
		);
		if (outcome.status !== "ran")
			this.#options.logger.warn(
				{ job: job.id, channel: job.channel, outcome },
				"delegated report not answered",
			);
	}

	/**
	 * The process's own logged error, reported to an agent in its channel as a report turn: the
	 * host's own, at the owner tier, as in 0.8.
	 */
	runErrorReport(channel: ChannelKey, text: string): Promise<ScheduledOutcome> {
		return this.#options.conversations.background(
			systemReportTurn(this.#options.system, {
				channel,
				turnId: `error-${Date.now()}`,
				text,
			}),
		);
	}
}
