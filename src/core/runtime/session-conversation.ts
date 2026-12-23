import type { ChannelKey } from "../domain/conversation.ts";
import type { TurnConversation, TurnRequest } from "../domain/ports.ts";
import type {
	AgentTurnScope,
	SessionContext,
	SessionConversation,
} from "../domain/sessions.ts";
import { isTaskHelperChannel, isTodoChannel } from "../domain/task-channel.ts";
import { addresseeOf, type OwnerIdentity } from "../identity/owner-identity.ts";
import {
	type Principal,
	SYSTEM_PRINCIPAL,
} from "../identity/principal-store.ts";
import { addressee, type Speaker, THE_SPEAKER } from "../identity/speakers.ts";
import type { PrivateTurn } from "./extensions/private-seals.ts";
import type { PiAgentRuntimeOptions, WorkerScope } from "./runtime-types.ts";

/** A one-call helper reports into shared history. Its extensions must not load personal memory. */
export function sessionMemory(
	agent: AgentTurnScope | undefined,
	worker: WorkerScope | undefined,
	persona: () => SessionContext["memory"] | undefined,
): SessionContext["memory"] {
	if (
		agent &&
		(isTaskHelperChannel(agent.session) || isTodoChannel(agent.session))
	)
		return "none";
	if (worker) return worker.memory;
	return agent ? "speaker" : (persona() ?? "speaker");
}

/**
 * Whom a conversation serves as something says so: an agent's is shared; another is as the turn
 * says, else as the host's record says; undefined when neither does.
 */
export async function namedConversation(
	key: ChannelKey,
	request: Pick<TurnRequest, "agent" | "conversation"> | undefined,
	options: Pick<PiAgentRuntimeOptions, "conversationOf">,
): Promise<TurnConversation | undefined> {
	if (request?.agent) return { visibility: "shared" };
	return request?.conversation ?? (await options.conversationOf?.(key));
}

/**
 * Whom a new session's conversation serves: as the turn or the host's record names it, else
 * shared, never the owner's by default. A private one's person is looked up for their name and
 * pronouns.
 */
export async function sessionConversation(
	key: ChannelKey,
	request: Pick<TurnRequest, "agent" | "conversation"> | undefined,
	options: Pick<PiAgentRuntimeOptions, "conversationOf" | "principalOf">,
): Promise<SessionConversation> {
	const given = await namedConversation(key, request, options);
	if (given?.visibility !== "private") return { visibility: "shared" };
	const principal = await options.principalOf?.(given.principalId);
	return {
		visibility: "private",
		principalId: given.principalId,
		...(principal ? { principal } : {}),
	};
}

/** Whether the turn names its conversation otherwise than the session was made for, so it is rebuilt. */
export function conversationChanged(
	session: SessionConversation,
	given: TurnConversation | undefined,
): boolean {
	if (!given) return false;
	if (given.visibility !== session.visibility) return true;
	return (
		given.visibility === "private" &&
		session.visibility === "private" &&
		given.principalId !== session.principalId
	);
}

/**
 * Whom a session's tool descriptions address: the primary owner as configured, so their own
 * conversations read as in 0.8; another private conversation's person by their name and
 * pronouns; and the speaker, unnamed, in a shared one or a private one of someone the host has
 * no name for.
 */
export function sessionAddressee(
	conversation: SessionConversation,
	owner: OwnerIdentity & { id: string },
): OwnerIdentity {
	if (conversation.visibility !== "private") return THE_SPEAKER;
	if (conversation.principalId === owner.id) return owner;
	const named = namedPrincipal(conversation);
	return named ? addresseeOf(named) : THE_SPEAKER;
}

/**
 * A private conversation's person, when the host knows them by a name: one carried over from 0.8
 * may be named by their id alone until someone names them, and an id is no name to address.
 */
export function namedPrincipal(
	conversation: SessionConversation,
): Principal | undefined {
	if (conversation.visibility !== "private") return undefined;
	const { principal } = conversation;
	return principal && principal.displayName !== principal.id
		? principal
		: undefined;
}

/**
 * Whom a turn's approvals and answers name: a private conversation's person as its session
 * addresses them; the host's own turns and the primary owner as the owner; anyone else, a
 * second owner too, by their name.
 */
export function turnAddressee(
	speaker: Speaker | undefined,
	session: { conversation: SessionConversation; addressee: OwnerIdentity },
	owner: OwnerIdentity & { id: string },
): OwnerIdentity {
	const { conversation } = session;
	if (
		speaker &&
		conversation.visibility === "private" &&
		speaker.principalId === conversation.principalId &&
		session.addressee !== THE_SPEAKER
	)
		return session.addressee;
	const own =
		!speaker ||
		speaker.principalId === owner.id ||
		speaker.principalId === SYSTEM_PRINCIPAL;
	return own ? owner : addressee({ ...speaker, tier: "member" }, owner);
}

/**
 * Whose memory a session's running turn reads: a private conversation's person's, whoever speaks
 * in it, and in a shared one the speaker's; no one's for the host's own turns there, nor while
 * no turn runs.
 */
export function memoryReader(
	conversation: SessionConversation,
	speaker: Speaker | undefined,
): string | undefined {
	if (conversation.visibility === "private") return conversation.principalId;
	if (!speaker || speaker.principalId === SYSTEM_PRINCIPAL) return undefined;
	return speaker.principalId;
}

/**
 * What a session's running turn reads of people's own: `memory`, whose memory its requests carry,
 * and `turn`, whose private tool results, which a turn kept out of memory reads all the same.
 * `person` is a private conversation's, for whom its summaries are written.
 */
export function turnReaders(
	conversation: SessionConversation,
	speaker: () => Speaker | undefined,
	withheld: () => boolean,
): {
	person: string | undefined;
	memory(): string | undefined;
	turn(): PrivateTurn;
} {
	return {
		person:
			conversation.visibility === "private"
				? conversation.principalId
				: undefined,
		memory: () =>
			withheld() ? undefined : memoryReader(conversation, speaker()),
		turn: () => {
			const who = speaker();
			const own = memoryReader(conversation, who);
			const host = who?.principalId === SYSTEM_PRINCIPAL;
			const privateTo = own ?? who?.principalId;
			return {
				own,
				host,
				seal: {
					...(privateTo === undefined ? {} : { privateTo }),
					// The host's turn wrote it from what the host's turns read, so they may read it.
					...(host ? { host } : {}),
					sealed: true,
				},
			};
		},
	};
}

/**
 * Why a turn may not run in the session's conversation: someone other than its person speaking
 * in a private one. The host's own turns may.
 */
export function refusedSpeaker(
	conversation: SessionConversation,
	speaker: Speaker,
): string | undefined {
	if (conversation.visibility !== "private") return undefined;
	if (
		speaker.principalId === conversation.principalId ||
		speaker.principalId === SYSTEM_PRINCIPAL
	)
		return undefined;
	return `the conversation is private to ${conversation.principalId}, so a turn of ${speaker.principalId} may not run in it`;
}
