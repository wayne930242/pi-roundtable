import type { SQL } from "bun";
import {
	allowsTaskTools,
	BOOK_TOOL_GROUP,
	ENTRY_TOOL_GROUP,
	type TaskToolGroup,
	taskToolGroup,
} from "../../agents/task-tool-scope.ts";
import type { SessionContext } from "../../domain/sessions.ts";
import { contactLogin } from "../../identity/contact.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import type { AgentServer } from "../../plugin-api/services.ts";
import { ToolRefusal } from "../../plugin-api/tool-turn.ts";
import {
	bindBook,
	coordinatorIdentity,
	generation,
	type LedgerHost,
} from "./access.ts";
import { fileUnassigned, text } from "./commands.ts";
import { type LedgerTask, TaskLedgerError } from "./ledger.ts";
import type { TaskRow } from "./reads.ts";

export const unavailable = "This task is not available here.";

/** Only the current brief, never session links or a revision log. */
export function current(task: LedgerTask | TaskRow | undefined) {
	if (!task) throw new ToolRefusal(unavailable);
	return JSON.stringify({
		id: task.id,
		version: task.version,
		status: task.status,
		title: task.title,
		description: task.description,
		assignee: task.assignee,
		handoff: task.handoff,
		progress: task.progress,
	});
}

/** Private to task_create. An ordinary forTurn view has no direct-message proof.
 * File a new row and its event without acquiring a manager or worker grant. */
export function entryCreator(sql: SQL, host: LedgerHost) {
	return async (
		turn: ToolTurn,
		input: { title?: string; description?: string },
		live: () => boolean,
	) => {
		const { speaker, agent: scope, channel } = turn;
		if (
			!speaker?.id ||
			!scope ||
			channel !== scope.home ||
			turn.provenance ||
			!live()
		)
			throw new TaskLedgerError("denied");
		const { directory, team } = host.server;
		const agent = scope.name;
		const login = coordinatorIdentity(channel, speaker);
		const title = text(input.title ?? "");
		const description = text(input.description ?? "");
		const book = await bindBook(host, speaker)();
		return sql.begin(async (tx) => {
			const group = taskToolGroup(scope, directory, () => team.coordinator());
			if (
				(group !== ENTRY_TOOL_GROUP && group !== BOOK_TOOL_GROUP) ||
				!directory.isFixedEntry?.(agent) ||
				scope.name !== agent ||
				!(await generation(tx, host, book.team, agent)) ||
				!(await lockOwner(tx, book.owner, login)) ||
				!live()
			)
				throw new TaskLedgerError("denied");
			const row = await fileUnassigned(
				tx,
				{ ...book, agent },
				title,
				description,
			);
			if (!live()) throw new TaskLedgerError("denied");
			return current(row);
		});
	};
}

export function groupOf(session: SessionContext, server: AgentServer) {
	if (
		session.kind !== "agent" ||
		session.homeChannel !== session.agent?.home ||
		session.turnChannel !== session.homeChannel
	)
		return undefined;
	return taskToolGroup(session.agent, server.directory, () =>
		server.team.coordinator(),
	);
}

/** Snapshot the reader before a ledger read and recheck against the running turn. */
export function liveReader(
	session: SessionContext,
	turn: ToolTurn,
	group: TaskToolGroup,
	inScope: () => boolean,
) {
	const { signal } = turn;
	const speaker = turn.speaker?.id;
	const principal = turn.speaker?.principalId;
	const login = contactLogin(turn.speaker);
	return () => {
		const current = session.speaker();
		const now = contactLogin(current);
		return (
			!signal?.aborted &&
			inScope() &&
			session.turnChannel === turn.channel &&
			current?.id === speaker &&
			current?.principalId === principal &&
			now?.provider === login?.provider &&
			now?.subject === login?.subject &&
			allowsTaskTools(
				group,
				current,
				session.byMessage?.(),
				session.provenance?.(),
			)
		);
	};
}
