import type { SQL, TransactionSQL } from "bun";
import type { Speaker } from "../../identity/speakers.ts";
import type { StandingTiming } from "../schedules/standing.ts";
import type { LedgerHost } from "./access.ts";
import { draftOpening, type Opening } from "./draft-admission.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";

export interface ScheduledOpening {
	request: string;
	slot: number;
	due: Date;
	document: string;
	/** The task's. */
	title: string;
	observedVersion: number;
}

interface Due
	extends Pick<StandingTiming, "timeZone" | "recurrence" | "nextRun"> {
	request: string;
	slot: number;
	owner: string;
	taskId: string;
	assignmentVersion: number;
	version: number;
}

/** Called with the task locked, so a concurrent pause/removal either prevents
 * dispatch or observes a turn already dispatched (which has its own Stop). */
export async function checkTiming(
	tx: TransactionSQL,
	{ request, slot }: Pick<ScheduledOpening, "request" | "slot">,
) {
	const [live] = await tx`SELECT 1 FROM ledger_standing_schedules
		WHERE request_id=${request} AND slot=${slot} AND NOT paused AND NOT removed`;
	if (!live) throw new TaskLedgerError("denied");
}

/** Like a room schedule, spend before starting. A crash, missed run, revoked
 * grant or failed turn cannot put the occurrence back. The clock does not get
 * a task document, and only the winning claim reads the confirmation. */
async function claimTiming(
	sql: SQL,
	team: string,
	row: Due,
	next: Date | undefined,
) {
	const { request, slot, owner, taskId, nextRun: due } = row;
	const [claimed]: { document: string; title: string; eligible: boolean }[] =
		await sql`
		UPDATE ledger_standing_schedules s SET next_run=${next ?? null}
		FROM ledger_tasks t JOIN ledger_standing_decisions d ON d.request_id=t.standing_request_id
		WHERE s.request_id=${request} AND s.slot=${slot} AND s.next_run=${due}
		AND t.standing_request_id=s.request_id AND t.team_id=${team} AND t.owner_id=${owner} AND t.id=${taskId}
		RETURNING d.settings->>'document' AS document, t.title, t.status='open' AND t.assignee=d.settings->>'assignee'
		AND t.assignment_version=s.assignment_version AS eligible`;
	if (claimed?.eligible)
		return {
			request,
			slot,
			due,
			document: claimed.document,
			title: claimed.title,
			observedVersion: row.version,
		};
}

export function standingDispatch(
	sql: SQL,
	host: LedgerHost,
	view: (owner: Speaker, opening: Opening) => TaskLedgerView,
) {
	const { team } = host.server;
	async function start(
		{ owner, taskId, assignmentVersion, version }: Due,
		timing: ScheduledOpening,
		stopping: () => boolean,
	) {
		const speaker = await host.identity.speakerFor(owner);
		const open = team.taskConversation;
		if (
			!open?.withSubmission ||
			speaker.principalId !== owner ||
			speaker.tier !== "owner" ||
			stopping()
		)
			return;
		await using opening = draftOpening(sql, assignmentVersion, true, timing);
		const manager = view(speaker, opening);
		const { conversationId } = opening;
		const requestId = crypto.randomUUID();
		const recheck = async () => {
			if (stopping()) throw new TaskLedgerError("denied");
		};
		await open.withSubmission(
			speaker,
			manager,
			{
				taskId,
				conversationId,
				version,
				requestId,
				resume: false,
				recheck,
				veto: stopping,
			},
			async () => {
				const conversation = await open(speaker, manager, conversationId);
				const result = await conversation.handoff(
					timing.document,
					recheck,
					stopping,
					requestId,
				);
				if (!result.ok && !result.stopped) throw result.error;
			},
		);
	}
	return async (now: Date): Promise<StandingTiming[]> => {
		const teamId = team.teamId ?? team.guildId;
		if (!teamId || !host.campaigns || !team.taskConversation?.withSubmission)
			return [];
		const rows: Due[] =
			await sql`SELECT t.id AS "taskId",t.owner_id AS owner,t.version,
			s.request_id AS request,s.slot,s.assignment_version AS "assignmentVersion",s.next_run AS "nextRun",
			d.settings->'schedules'->s.slot AS recurrence,d.settings->>'timeZone' AS "timeZone"
			FROM ledger_standing_schedules s JOIN ledger_tasks t ON t.standing_request_id=s.request_id
			JOIN ledger_standing_decisions d ON d.request_id=s.request_id
			WHERE s.next_run<=${now} AND t.team_id=${teamId} AND d.status='confirmed'
			ORDER BY s.next_run,s.request_id,s.slot`;
		return rows.map((row) => ({
			recurrence: row.recurrence,
			timeZone: row.timeZone,
			nextRun: row.nextRun,
			async claim(next) {
				const timing = await claimTiming(sql, teamId, row, next);
				if (timing) return (stopping) => start(row, timing, stopping);
			},
		}));
	};
}
