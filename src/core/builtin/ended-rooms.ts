import type { SQL, TransactionSQL } from "bun";
import type { TeamPlaces } from "../agents/team-places.ts";
import type { QueuePort } from "../contract/queue.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { AgentDirectory, AgentServer } from "../plugin-api/services.ts";

type Tx = SQL | TransactionSQL;
type EndedStretch = Parameters<
	NonNullable<AgentServer["runtime"]["discardEnded"]>
>[1];

/** Phases of an approval that nobody has settled. */
const LIVE = ["open", "queued", "dispatched", "stopping"];

/** What an ended stretch of an agent's or group's room left with the agent server. A group's room
 * is one conversation for each seat, and what the seats read of one another in the group's log. */
export function endedRooms(
	{ runtime }: Pick<AgentServer, "runtime">,
	store: Pick<AgentDirectory, "agents">,
	places: TeamPlaces,
	queue: Pick<QueuePort, "run">,
	teamId: string,
): AgentServer["endedRooms"] {
	if (!runtime.discardEnded) return undefined;
	const discard = runtime.discardEnded.bind(runtime);

	/** Everyone who may once have had a seat: a member who left keeps what the seat said. */
	function sessionsOf(room: ChannelKey): ChannelKey[] {
		const group = places.groupOf(room);
		if (group)
			return store
				.agents()
				.map((agent) => places.seatKey(group, agent.name, room));
		const agent = places.agentOf(room);
		return agent ? [places.scopeOf(agent, room).session] : [];
	}

	async function approvals(
		tx: Tx,
		room: ChannelKey,
		{ from, until }: Omit<EndedStretch, "messages">,
	) {
		const sessions = sessionsOf(room);
		const [table] =
			await tx`SELECT to_regclass('approval_operations') IS NOT NULL AS found`;
		if (!sessions.length || !table?.found) return [];
		const rows: { ref: string; live: boolean }[] = await tx`
			SELECT ref, phase = ANY(${tx.array(LIVE, "TEXT")}) AND (dispatched OR expires_at > clock_timestamp()) AS live
			FROM approval_operations WHERE scope_id = ANY(${tx.array(sessions, "TEXT")})
			AND (binding::jsonb->>'heldAt')::numeric >= ${from.getTime()}
			AND (${until?.getTime() ?? null}::numeric IS NULL
				OR (binding::jsonb->>'heldAt')::numeric < ${until?.getTime() ?? null})`;
		return rows;
	}

	return {
		async waits(tx, room, stretch) {
			return (await approvals(tx, room, stretch)).some(({ live }) => live);
		},
		async erase(tx, room, stretch) {
			const refs = (await approvals(tx, room, stretch)).map(({ ref }) => ref);
			if (refs.length)
				await tx`DELETE FROM approval_operations WHERE ref = ANY(${tx.array(refs, "UUID")})`;
			const group = places.groupOf(room);
			if (!group) return;
			const rows: { id: string }[] =
				await tx`SELECT id::text FROM agent_group_messages
				WHERE guild_id=${teamId} AND group_name=${places.logName(group, room)}
				AND created_at >= ${stretch.from}
				AND (${stretch.until ?? null}::timestamptz IS NULL OR created_at < ${stretch.until ?? null})`;
			if (rows.length)
				await tx`DELETE FROM agent_group_messages WHERE guild_id=${teamId}
					AND id = ANY(${tx.array(
						rows.map(({ id }) => id),
						"BIGINT",
					)})`;
		},
		async discard(room, stretch) {
			// An archived agent's last conversation is closed by nothing else until it is restored.
			if (places.agentOf(room)?.status === "archived")
				await queue.run(room, async () => {
					if (places.agentOf(room)?.status !== "archived") return;
					for (const session of sessionsOf(room))
						await runtime.startFresh(session);
				});
			for (const session of new Set([room, ...sessionsOf(room)]))
				await discard(session, stretch);
		},
	};
}
