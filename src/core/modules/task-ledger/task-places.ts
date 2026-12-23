import type { SQL, TransactionSQL } from "bun";
import type { ChannelKey } from "../../domain/sessions.ts";
import type { TaskPlaces } from "../../domain/task-background.ts";
import { taskConversationOf } from "../../domain/task-channel.ts";
import { plainLine, shorten } from "../../presentation/markdown-text.ts";
import { generation, type LedgerHost, requiresReassignment } from "./access.ts";
import type { Target } from "./inbox-hooks.ts";

/** A conversation that takes work back, as read; never a grant. The dispatch checks it again. */
export interface TaskPlace extends Target {
	conversationId: string;
	assignmentVersion: number;
	version: number;
	agent: string;
	title: string;
	closed: boolean;
	started: boolean;
}

interface Found extends TaskPlace {
	status: "open" | "completed" | "archived";
	assignee: string | null;
	birth: string | null;
	current: number;
	campaign: boolean;
}

/** Why no turn runs there now, in words a schedule's status can carry; else the place itself.
 * With `lock`, the caller reads under the task lock and may decide on it. A conversation that has
 * had no turn yet takes none: what starts it is the owner's own confirmation of its brief. */
export async function findPlace(
	tx: TransactionSQL,
	host: LedgerHost,
	channel: ChannelKey,
	principalId: string | undefined,
	lock = false,
): Promise<TaskPlace | string> {
	const { team, directory } = host.server;
	const teamId = team.teamId ?? team.guildId;
	const id = taskConversationOf(channel);
	const gone = "there is no such task conversation";
	if (!teamId || !id) return gone;
	if (lock)
		await tx`SELECT 1 FROM ledger_tasks t WHERE t.team_id=${teamId} AND (t.owner_id, t.id) IN (
			SELECT owner_id, task_id FROM ledger_events WHERE conversation_id=${id} AND team_id=${teamId}) FOR UPDATE`;
	const [found]: Found[] =
		await tx`SELECT e.team_id AS team, e.owner_id AS owner, e.task_id AS "taskId",
			e.conversation_id AS "conversationId", e.assignment_version AS "assignmentVersion", e.session_agent AS agent,
			e.campaign_enabled AS campaign, t.version, t.title, t.status, t.assignee, t.assignee_generation AS birth,
			t.assignment_version AS current,
			EXISTS (SELECT 1 FROM ledger_campaign_closings x WHERE x.conversation_id=e.conversation_id) AS closed,
			CASE WHEN e.campaign_enabled THEN EXISTS (SELECT 1 FROM ledger_campaigns c WHERE c.conversation_id=e.conversation_id)
				ELSE EXISTS (SELECT 1 FROM ledger_turn_requests r WHERE r.conversation_id=e.conversation_id AND r.dispatch_turn_id IS NOT NULL)
				OR EXISTS (SELECT 1 FROM ledger_messages m WHERE m.conversation_id=e.conversation_id AND m.role='assistant') END AS started
		FROM ledger_events e JOIN ledger_tasks t ON t.team_id=e.team_id AND t.owner_id=e.owner_id AND t.id=e.task_id
		WHERE e.conversation_id=${id} AND e.team_id=${teamId}`;
	if (!found) return gone;
	if (principalId !== undefined && found.owner !== principalId)
		return "the task belongs to someone else";
	if (found.status !== "open") return `the task is ${found.status}`;
	if (
		found.current !== found.assignmentVersion ||
		found.assignee !== found.agent
	)
		return "the task was reassigned";
	const birth = await generation(tx, host, teamId, found.agent);
	if (!birth)
		return directory.agent(found.agent)?.status === "archived"
			? "the knight is archived"
			: "the knight is not available";
	if (birth !== found.birth) return "the knight was replaced";
	if (
		await requiresReassignment(tx, host, {
			conversation_id: id,
			session_agent: found.agent,
			campaign_enabled: found.campaign,
		})
	)
		return "the task must be assigned to another knight";
	const { team: book, owner, taskId, assignmentVersion } = found;
	const { version, agent, title, closed, started } = found;
	return {
		team: book,
		owner,
		taskId,
		conversationId: id,
		assignmentVersion,
		version,
		agent,
		title,
		closed,
		started,
	};
}

/** How much of a title a card shows. */
const TITLE_CHARS = 80;

/** Why the place takes no new turn, beyond what `findPlace` says. */
export function placeRefusal({ closed, started }: TaskPlace) {
	if (closed) return "the conversation is closed";
	if (!started) return "the conversation has not started";
	return undefined;
}

/** What the schedule and delegation tools of a task conversation ask, each time they run. */
export function ledgerPlaces(sql: SQL, host: LedgerHost): TaskPlaces {
	return {
		assigned: ({ name, home, task }) =>
			sql.begin(async (tx) => {
				const place = await findPlace(tx, host, home, undefined);
				return (
					typeof place !== "string" &&
					place.agent === name &&
					place.taskId === task?.taskId &&
					place.conversationId === task.conversationId
				);
			}),
		refusal: (channel, principalId, use) =>
			sql.begin(async (tx) => {
				const place = await findPlace(tx, host, channel, principalId);
				if (typeof place === "string") return place;
				if (use === "read") return undefined;
				// As for a post in a knight's room: text nobody vouches for leaves nothing behind it
				// that runs later as the owner. The lease is the running turn's own.
				const [post] = await tx`SELECT 1 FROM ledger_status_cards c
					JOIN ledger_task_inbox i ON i.dispatched=c.lease WHERE c.conversation_id=${place.conversationId} LIMIT 1`;
				if (post)
					return "a turn that a Webhook started sets up, changes and cancels nothing; ask the owner to";
				return use === "start" ? placeRefusal(place) : undefined;
			}),
		named: (channel, principalId) =>
			sql.begin(async (tx) => {
				const place = await findPlace(tx, host, channel, principalId);
				if (typeof place === "string") return undefined;
				const title = place.title.replace(/\s+/g, " ").trim();
				if (!title) return undefined;
				const knight = host.server.directory.agent(place.agent)?.displayName;
				return {
					title: plainLine(shorten(title, TITLE_CHARS)),
					knight: plainLine(knight ?? place.agent),
				};
			}),
	};
}
