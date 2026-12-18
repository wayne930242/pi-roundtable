import {
	allowsTaskTools,
	type TaskToolGroup,
	taskToolGroup,
} from "../../agents/task-tool-scope.ts";
import type { SessionContext } from "../../domain/sessions.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import type { AgentServer } from "../../plugin-api/services.ts";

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
	return () => {
		const current = session.speaker();
		return (
			!signal?.aborted &&
			inScope() &&
			session.turnChannel === turn.channel &&
			current?.id === speaker &&
			current?.principalId === principal &&
			allowsTaskTools(
				group,
				current,
				session.byMessage?.(),
				session.provenance?.(),
			)
		);
	};
}
