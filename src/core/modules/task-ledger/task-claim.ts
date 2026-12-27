import { setTimeout as sleep } from "node:timers/promises";
import type { SQL } from "bun";
import type {
	BackgroundTurn,
	ChannelClaim,
	QueuePort,
	ScheduledOutcome,
} from "../../contract/channels.ts";
import type { TurnResult } from "../../domain/conversation.ts";
import { IdentityError } from "../../domain/errors.ts";
import { taskConversationOf } from "../../domain/task-channel.ts";
import {
	isTurnNotStarted,
	TurnNotStartedError,
} from "../../domain/task-turn-guard.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { Speaker } from "../../identity/speakers.ts";
import { HostStoppingError } from "../../kernel/errors.ts";
import type { Service } from "../../plugin-api/plugin.ts";
import { outcome } from "../../routing/settle-turn.ts";
import { keepWithdrawal, withdrawn } from "../../routing/withdrawal.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import type { LedgerHost } from "./access.ts";
import type { Errand } from "./errands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import { occupiedElsewhere } from "./main-turn.ts";
import { findPlace, placeRefusal, type TaskPlace } from "./task-places.ts";

/** Between looks at a task that another process is working on. */
const POLL_MS = 2000;
/** As a run found too late: after this long behind another process, it is skipped. */
const WAIT_MS = 12 * 3_600_000;
/** A revision or a login can change between the look and the admission; look again this often. */
const TRIES = 5;

const skipped = (reason: string): ScheduledOutcome => ({
	status: "skipped",
	reason,
});

function identityReason(error: unknown) {
	if (error instanceof IdentityError) return error.message;
	throw error;
}
const words = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/**
 * The claim of the ledger's task conversations: a due schedule or a delegated report runs there as
 * its creator, through the same reservation, queue and locked dispatch as the Webhook inbox. It
 * takes no messages; people speak through the authenticated task surfaces.
 */
export function taskClaim(
	sql: SQL,
	host: LedgerHost,
	queue: Pick<QueuePort, "closed">,
	manager: (speaker: Speaker, errand: Errand) => TaskLedgerView,
	recover: () => Promise<void>,
): { claim: ChannelClaim; service: Service } {
	const stop = new AbortController();
	const stopping = () => stop.signal.aborted || queue.closed;
	const stopped = () => skipped(new HostStoppingError().message);
	const pause = () =>
		sleep(POLL_MS, undefined, { signal: stop.signal }).catch(() => {});

	function refused({ target, report, provenance, approval }: BackgroundTurn) {
		if (target !== PERSONAL_TARGET.name)
			return `a task conversation answers only "${PERSONAL_TARGET.name}" background turns`;
		if (approval || (provenance && !report))
			return "a task conversation takes only its schedules and delegated reports";
		if (!host.server.team.taskConversation?.withSubmission)
			return "this host's agent team runs no task turns";
		return undefined;
	}

	async function look(
		turn: BackgroundTurn & { speaker: Speaker },
		lock: boolean,
	): Promise<{ place: TaskPlace; busy: boolean } | string> {
		const { channel } = turn;
		const { principalId, tier } = turn.speaker;
		// The router checked the creator just now, but the task can have been busy since.
		const speaker = lock
			? await host.identity.speakerFor(principalId, tier).catch(identityReason)
			: turn.speaker;
		if (typeof speaker === "string") return speaker;
		return sql.begin(async (tx) => {
			const place = await findPlace(tx, host, channel, principalId, lock);
			if (typeof place === "string") return place;
			const reason = placeRefusal(place);
			if (reason !== undefined) return reason;
			// The tier can be a cached one, so the row is read as well.
			if (speaker.tier !== "owner" || !(await lockOwner(tx, place.owner)))
				return "its creator is no longer an owner";
			return { place, busy: lock && (await occupiedElsewhere(tx, place)) };
		});
	}

	/** One attempt. The errand is spent only in the transaction that dispatches it. */
	async function submit(
		{ principalId, tier }: Speaker,
		{ taskId, conversationId, version, owner }: TaskPlace,
		errand: Errand,
		gone: () => Promise<string | undefined>,
	): Promise<TurnResult> {
		const open = host.server.team.taskConversation;
		const speaker = await host.identity.speakerFor(principalId, tier);
		if (
			!open?.withSubmission ||
			speaker.tier !== "owner" ||
			speaker.principalId !== owner
		)
			throw new TaskLedgerError("denied");
		const book = manager(speaker, errand);
		const requestId = crypto.randomUUID();
		const recheck = async () => {
			if (stopping() || (await gone()) !== undefined)
				throw new TurnNotStartedError();
		};
		// Thrown rather than answered, so that the task's card tells it from a failure.
		const veto = () => {
			if (stopping()) throw new TurnNotStartedError();
			return false;
		};
		return open.withSubmission(
			speaker,
			book,
			{
				taskId,
				conversationId,
				version,
				requestId,
				resume: false,
				requireUnclosed: true,
				recheck,
				veto,
			},
			async () => {
				const conversation = await open(speaker, book, conversationId);
				return conversation.handoff(errand.message, recheck, veto, requestId);
			},
		);
	}

	async function run(
		turn: BackgroundTurn & { speaker: Speaker },
	): Promise<ScheduledOutcome> {
		const late = performance.now() + WAIT_MS;
		// Its schedule can be cancelled, paused or changed for as long as the run waits.
		const gone = () => withdrawn(turn);
		// The ledger stores neither; a report quotes what a page or a tool gave it.
		const message = turn.text.toWellFormed().replaceAll("\0", "");
		let failures = 0;
		for (;;) {
			if (stopping()) return stopped();
			const reason = await gone();
			if (reason !== undefined) return skipped(reason);
			const found = await look(turn, true);
			if (typeof found === "string") return skipped(found);
			const { place, busy } = found;
			if (busy) {
				if (performance.now() >= late)
					return skipped("the task was busy for too long");
				// The process that had it may be gone.
				await recover();
				await pause();
				continue;
			}
			const { team, owner, taskId, conversationId, assignmentVersion } = place;
			const errand: Errand = {
				team,
				owner,
				taskId,
				conversationId,
				assignmentVersion,
				message,
				timeLimitMs: turn.timeLimitMs,
				cause: turn.cause ?? { kind: "report", name: turn.author.name },
				spent: false,
			};
			try {
				return outcome(await submit(turn.speaker, place, errand, gone));
			} catch (error) {
				// A veto rolls back the transaction that spent it.
				if (errand.spent && !isTurnNotStarted(error))
					return {
						status: "failed",
						error: `the turn did not end as it should (${words(error)})`,
					};
				// Refused before any dispatch: the next look says why, or that it may go again.
				if (stopping()) return stopped();
				if (++failures >= TRIES)
					return {
						status: "failed",
						error: `the turn could not start (${words(error)})`,
					};
				if (failures > 1) await pause();
			}
		}
	}

	return {
		claim: {
			name: "task-conversations",
			// No other claim answers a task conversation, not even one that owns every channel.
			priority: Number.MAX_SAFE_INTEGER,
			owns: (channel) => taskConversationOf(channel) !== undefined,
			admit: () => undefined,
			queuesBackground: true,
			postsInPlace: true,
			takesSystemReports: false,
			async startFresh() {
				throw new TaskLedgerError("denied");
			},
			async backgroundRefusal(turn) {
				const reason = refused(turn);
				if (reason !== undefined) return reason;
				const found = await look(turn, false);
				return typeof found === "string" ? found : undefined;
			},
			async background(turn) {
				const { speaker } = turn;
				if (!speaker)
					return skipped(
						"a background turn reaches a task through the router, which says whom it runs as",
					);
				const reason = refused(turn);
				return reason === undefined
					? run(keepWithdrawal(turn, { ...turn, speaker }))
					: skipped(reason);
			},
		},
		service: { name: "task-errands", beginDrain: () => stop.abort() },
	};
}
