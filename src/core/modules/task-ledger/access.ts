import type { TransactionSQL } from "bun";
import { isHelper } from "../../agents/agent-rules.ts";
import type { QueuePort } from "../../contract/queue.ts";
import { parseChannelKey } from "../../contract/surface.ts";
import type { AgentTurnScope, ChannelKey } from "../../domain/sessions.ts";
import { parseIdentity } from "../../identity/actor-facts.ts";
import { contactLogin } from "../../identity/contact.ts";
import type { IdentityService } from "../../identity/identity-port.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { Logger } from "../../kernel/log.ts";
import type { AgentServer } from "../../plugin-api/services.ts";
import type { Producer } from "./approval-origins.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { LiveLink } from "./reads.ts";

export interface LedgerHost {
	/** Bound only at linked preflight, never on another ledger or runtime. */
	approvalProducer?: Producer;
	/** Applies only when preparing a link, never reinterprets a stored conversation. */
	campaigns?: boolean;
	/** The coordinator looks over each task an owner makes before the owner can start it. */
	reviewNewTasks?: boolean;
	/** A policy may veto a first closing under the task lock. Inspect durable state
	 * on this transaction; a rejection rolls it back and never invalidates a retry. */
	checkClosing?(
		tx: TransactionSQL,
		campaign: Book & { taskId: string; conversationId: string },
	): Promise<void>;
	identity: IdentityService;
	server: AgentServer;
	/** What deleting a task for good needs of the host; without it no task can be. */
	purging?: { queue: Pick<QueuePort, "size">; logger: Logger };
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

/** A book identifies the owner and team, not permission to read their tasks. */
export function bindBook(
	{ identity, server: { team } }: LedgerHost,
	speaker: Speaker | undefined,
) {
	const owner = speaker?.principalId;
	const tier = speaker?.tier;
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
		return { owner, team: teamId };
	};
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
	const authorize = bindBook(host, speaker);
	const scope = turn?.agent && { ...turn.agent };
	const task = scope?.task && { ...scope.task };
	const channel = turn?.channel;
	const { team, directory } = host.server;
	return async () => {
		const book = await authorize();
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
			const current = await generation(tx, host, book.team, agent);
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

/** As in admission, lock the task and any assignment definitions before the
 * owner, surface login and source. Even a rejected revision is private. */
export function guardChange<T>(
	apply: (tx: TransactionSQL, actor: Actor) => Promise<T>,
	guard: NonNullable<Parameters<TaskLedgerView["change"]>[2]>,
	identity?: IdentityRef,
) {
	const lock = guard.lock.bind(guard),
		veto = guard.veto.bind(guard);
	return async (tx: TransactionSQL, actor: Actor) => {
		if (actor.agent !== null) throw new TaskLedgerError("denied");
		const outcome = await apply(tx, actor).catch((error: unknown) => {
			if (error instanceof TaskLedgerError) return error;
			throw error;
		});
		if (
			!(await lockOwner(tx, actor.owner, identity)) ||
			(await lock(tx)) !== true ||
			veto() !== false
		)
			throw new TaskLedgerError("denied");
		if (outcome instanceof TaskLedgerError) throw outcome;
		return outcome;
	};
}

/** Keep the public conflict code while distinguishing a retained fixed entry from a stale revision. */
export class FixedEntryConflict extends TaskLedgerError {
	constructor() {
		super("conflict");
	}
}

export function checkNewWork(host: LedgerHost, name: string) {
	if (host.server.directory.isFixedEntry?.(name))
		throw new FixedEntryConflict();
}

/** Only a dispatch on this exact link authorizes continuing the conversation.
 * Input, the initial confirmation and even publication can all precede a veto.
 * Legacy links have no campaign: look for a dispatch witness or a real reply. */
export async function requiresReassignment(
	tx: TransactionSQL,
	host: LedgerHost,
	link: Pick<
		LiveLink,
		"conversation_id" | "session_agent" | "campaign_enabled"
	>,
) {
	if (!host.server.directory.isFixedEntry?.(link.session_agent)) return false;
	const id = link.conversation_id;
	const [started] = link.campaign_enabled
		? await tx`SELECT 1 FROM ledger_campaigns WHERE conversation_id=${id}`
		: await tx`SELECT 1 FROM ledger_turn_requests WHERE conversation_id=${id} AND progress_after IS NOT NULL
			UNION ALL SELECT 1 FROM ledger_messages WHERE conversation_id=${id} AND role='assistant'
			UNION ALL SELECT 1 FROM ledger_approval_origins WHERE conversation_id=${id} LIMIT 1`;
	return !started;
}

/** Existing links and their history still refer to the original assignment. */
export async function assignmentGeneration(
	tx: TransactionSQL,
	host: LedgerHost,
	team: string,
	name: string,
) {
	const birth = await generation(tx, host, team, name);
	if (!birth || host.server.directory.isFixedEntry?.(name))
		throw new TaskLedgerError("invalid");
	return birth;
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
