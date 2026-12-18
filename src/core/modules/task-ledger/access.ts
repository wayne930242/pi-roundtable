import type { TransactionSQL } from "bun";
import { isHelper } from "../../agents/agent-rules.ts";
import { parseChannelKey } from "../../contract/surface.ts";
import type { AgentTurnScope, ChannelKey } from "../../domain/sessions.ts";
import { parseIdentity } from "../../identity/actor-facts.ts";
import { contactLogin } from "../../identity/contact.ts";
import type { IdentityService } from "../../identity/identity-port.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { AgentServer } from "../../plugin-api/services.ts";
import { TaskLedgerError } from "./ledger.ts";

export interface LedgerHost {
	/** Applies only when preparing a link, never reinterprets a stored conversation. */
	campaigns?: boolean;
	/** A policy may veto a first closing under the task lock. Inspect durable state
	 * on this transaction; a rejection rolls it back and never invalidates a retry. */
	checkClosing?(
		tx: TransactionSQL,
		campaign: Book & { taskId: string; conversationId: string },
	): Promise<void>;
	identity: IdentityService;
	server: AgentServer;
}

type TaskScope = NonNullable<AgentTurnScope["task"]>;

export interface Book {
	owner: string;
	team: string;
}

export type Actor = Book &
	(
		| { manager: true; agent: string | null; generation?: string }
		| ({ manager: false; agent: string; generation: string } & TaskScope)
	);

/** Surface contacts may use a provider-qualified id or the surface's legacy subject. */
export function coordinatorIdentity(channel: ChannelKey, reader: Speaker) {
	const { id: speaker, principalId: owner } = reader;
	return (
		contactLogin(reader) ??
		parseIdentity(speaker) ??
		(speaker === owner
			? undefined
			: {
					provider: parseChannelKey(channel).surface,
					subject: speaker,
				})
	);
}

/** Snapshot the authenticated context before any await, but recheck its privileges on every call. */
export function bindActor(
	host: LedgerHost,
	speaker: Speaker | undefined,
	turn?: {
		channel: ChannelKey;
		agent: AgentTurnScope | undefined;
	},
) {
	const owner = speaker?.principalId;
	const tier = speaker?.tier;
	const scope = turn?.agent && { ...turn.agent };
	const task = scope?.task && { ...scope.task };
	const channel = turn?.channel;
	const {
		identity,
		server: { team, directory },
	} = host;
	return async () => {
		if (
			!owner ||
			owner === SYSTEM_PRINCIPAL ||
			tier !== "owner" ||
			(await identity.tierOf(owner)) !== "owner"
		)
			throw new TaskLedgerError("denied");
		const teamId = team.teamId ?? team.guildId;
		if (!teamId) throw new TaskLedgerError("denied");
		const book = { owner, team: teamId };
		return async (tx: TransactionSQL): Promise<Actor> => {
			if (!turn) return { ...book, agent: null, manager: true };
			if (
				!scope ||
				scope.group !== undefined ||
				scope.session !== scope.home ||
				channel !== scope.home
			)
				throw new TaskLedgerError("denied");
			const agent = scope.name;
			const current = await generation(tx, host, teamId, agent);
			if (!current) throw new TaskLedgerError("denied");
			// A delegated session remains a worker even when it runs the coordinator's definition.
			if (scope.task !== undefined) {
				if (
					!task ||
					typeof task.taskId !== "string" ||
					typeof task.conversationId !== "string" ||
					channel !== `agenttask:${task.conversationId}`
				)
					throw new TaskLedgerError("denied");
				return {
					...book,
					agent,
					manager: false,
					generation: current,
					taskId: task.taskId,
					conversationId: task.conversationId,
				};
			}
			const place = directory.placeOwner?.(scope.home);
			if (
				place?.kind !== "agent" ||
				place.name !== agent ||
				team.coordinator() !== agent
			)
				throw new TaskLedgerError("denied");
			return { ...book, agent, generation: current, manager: true };
		};
	};
}

/** A deleted name can be reused. Bind grants and session links to the definition that held it.
 * Keep PostgreSQL's full timestamp precision; passing through a JS Date loses microseconds. */
export async function generation(
	tx: TransactionSQL,
	host: LedgerHost,
	team: string,
	name: string,
): Promise<string | undefined> {
	const agent = host.server.directory.agent(name);
	if (
		!agent ||
		agent.name !== name ||
		agent.status !== "active" ||
		isHelper(agent)
	)
		return undefined;
	const [row]: { generation: string }[] = await tx`
		SELECT extract(epoch FROM created_at)::text AS generation FROM agents
		WHERE guild_id = ${team} AND name = ${name} AND status = 'active' AND parent IS NULL
		FOR SHARE`;
	return row?.generation;
}
