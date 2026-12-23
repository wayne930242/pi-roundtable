import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import type {
	ContextWithSystemEvent,
	ExtensionFactory,
	SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import {
	callSeal,
	isPrivateTool,
	type PrivateSeal,
	readSeal,
} from "../../domain/private-tools.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import { MEMORY_TOOLS } from "../../modules/memory/owner-memory.ts";
import type { MemoryDraws } from "./memory-draws.ts";
import {
	asksSoleOwner,
	type PrivateTurn,
	readerTurn,
	sealPrivateCalls,
} from "./private-seals.ts";

export { MemoryDraws } from "./memory-draws.ts";

type Messages = ContextWithSystemEvent["messages"];

/** What the model reads in place of a result that holds someone else's memory. */
export const HIDDEN_MEMORY = "(another person's private memory, hidden)";
/** What it reads in place of a memory result recorded before results said whose they were. */
export const HIDDEN_UNRECORDED_MEMORY =
	"(a private memory result that does not say whose it is, hidden)";

const MEMORY = new Set<string>(MEMORY_TOOLS);
// Validation errors and interrupted calls can precede the tool's privateTo tag.
const isPrivateCall = (name: string) => MEMORY.has(name) || isPrivateTool(name);

/** Whether a session with these tools registered loaded someone's memory: its memory tools, and its prompt's section with them. */
export function loadsMemory(registered: ReadonlySet<string>): boolean {
	return MEMORY_TOOLS.some((name) => registered.has(name));
}

/** The principal a result's details say it is private to, if they say. */
function privateTo(details: unknown): string | undefined {
	if (typeof details !== "object" || details === null) return undefined;
	const whose = (details as Record<string, unknown>).privateTo;
	return typeof whose === "string" ? whose : undefined;
}

/** Whose memory a request may carry, and whether its conversation is shared by several people. */
export interface MemoryView {
	shared: boolean;
	/** The principal whose memory the running turn reads; undefined for no one's. */
	reader: string | undefined;
	/**
	 * The principal whose results of plugins' private tools the turn reads, when that is not
	 * `reader`: a speaker kept out of memory still reads what their own calls found.
	 */
	own?: string;
	/** Whether the turn is the host's own: it reads the private results a tool marked `host`. */
	host?: boolean;
	/**
	 * The host's one owner, undefined while it has none or several. The host's own turn reads the
	 * results marked `host: "sole-owner"` only while they are this principal's.
	 */
	soleOwner?: string;
}

interface GuardView extends MemoryView {
	/** Bridge guard only: untagged built-in results belong to this legacy/recorded reader. */
	legacyOwner?: string;
	/** The recorded reader owns even unanswered built-in memory calls of this turn. */
	turnReader?: string;
	/** Whom the host's own turns count as, so what they sealed is that principal's. */
	hostOwner?: string;
}

/** Internal bridge check, including attribution of malformed or unanswered calls to their turn. */
export function guardHidesPrivateExchange(
	messages: Messages,
	view: GuardView,
): boolean {
	return hiddenExchanges(messages, view).size > 0;
}

type Assistant = Extract<Messages[number], { role: "assistant" }>;

/**
 * The apis whose signature on an answer's text names the message it was, its id and phase, rather
 * than reasoning: OpenAI's Responses, which every other api's signed text is not. Gemini signs a
 * text part with the thought signature of the reasoning behind it, and its converter sends it back.
 */
const MESSAGE_SIGNED = new Set([
	"openai-responses",
	"azure-openai-responses",
	"openai-codex-responses",
]);

/**
 * Whether the answer's replayed items were paired with reasoning it replays: OpenAI's Responses
 * pairs the ids of a response's message and calls with its reasoning item, and refuses a replay
 * that carries the ids without that item.
 */
function pairsReplay(message: Assistant): boolean {
	return (
		MESSAGE_SIGNED.has(message.api) &&
		message.content.some((part) => part.type === "thinking")
	);
}

/** A call's id without the item id OpenAI's Responses paired with its reasoning: `call|fc_…` reads `call`. */
const unpairedCallId = (id: string): string => id.split("|")[0] ?? id;

/** A message's signature without its item id, keeping its phase; undefined when it had none. */
function unpairedSignature(signature: string): string | undefined {
	try {
		const parsed: unknown = JSON.parse(signature);
		const phase =
			typeof parsed === "object" && parsed !== null && "phase" in parsed
				? parsed.phase
				: undefined;
		return typeof phase === "string"
			? JSON.stringify({ v: 1, id: "", phase })
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * An earlier answer without its reasoning, or undefined when it gave none: its thinking, encrypted
 * or not, the thought signatures of its tool calls, and those its provider signed its text with,
 * which may carry a person's memory as the turn read it. Where OpenAI's Responses paired the
 * answer's message and call ids with that reasoning, they go with it; each call keeps the id its
 * result answers, and each message its phase.
 */
function withoutReasoning(message: Assistant): Assistant | undefined {
	const signsReasoning = !MESSAGE_SIGNED.has(message.api);
	const unpair = pairsReplay(message);
	let changed = false;
	const content = message.content.flatMap((part): Assistant["content"] => {
		if (part.type === "thinking") {
			changed = true;
			return [];
		}
		if (part.type === "toolCall") {
			const { thoughtSignature, ...call } = part;
			const id = unpair ? unpairedCallId(part.id) : part.id;
			if (thoughtSignature === undefined && id === part.id) return [part];
			changed = true;
			return [{ ...call, id }];
		}
		if (
			part.type === "text" &&
			part.textSignature !== undefined &&
			(signsReasoning || unpair)
		) {
			changed = true;
			const { textSignature, ...text } = part;
			const kept = signsReasoning
				? undefined
				: unpairedSignature(textSignature);
			return [kept === undefined ? text : { ...text, textSignature: kept }];
		}
		return [part];
	});
	return changed ? { ...message, content } : undefined;
}

/** The ids of the earlier answers' calls whose reasoning goes, and their pairing with it. */
function unpairedCalls(messages: Messages, before: number): Set<string> {
	const ids = new Set<string>();
	for (const message of messages.slice(0, Math.max(before, 0)))
		if (message.role === "assistant" && pairsReplay(message))
			for (const part of message.content)
				if (part.type === "toolCall") ids.add(part.id);
	return ids;
}

/** Whether raw history contains a private exchange this view would hide (not reasoning/prompt changes). */
export function hidesPrivateExchange(
	messages: ContextWithSystemEvent["messages"],
	view: MemoryView,
): boolean {
	return hiddenExchanges(messages, publicView(view)).size > 0;
}

/** The view without what only the bridge guard may set. */
const publicView = ({
	shared,
	reader,
	own,
	host,
	soleOwner,
}: MemoryView): MemoryView => ({ shared, reader, own, host, soleOwner });

/**
 * The request's messages as the view allows, or undefined when they need no change. A private
 * exchange reads as a placeholder for other readers, its call's arguments as well as its result.
 * In shared history unowned built-in memory calls are hidden too, earlier reasoning is removed,
 * and persisted prompt states collapse to the current prompt alone.
 */
export function memoryProjection(
	messages: ContextWithSystemEvent["messages"],
	view: MemoryView,
): ContextWithSystemEvent["messages"] | undefined {
	// The running turn starts at the last message someone wrote; its own reasoning stays its own.
	const asked = messages.findLastIndex((message) => message.role === "user");
	const running = view.shared ? asked : -1;
	const hidden = hiddenExchanges(messages, publicView(view), asked);
	const unpaired = unpairedCalls(messages, running);
	let changed = false;
	const shown = messages.map((message, index) => {
		const projected = projectedMessage(message, {
			hidden,
			unpaired,
			earlier: index < running,
		});
		if (!projected) return message;
		changed = true;
		return projected;
	});
	const prompts = shown.filter((message) => message.role === "system").length;
	if (!view.shared || prompts <= 1) return changed ? shown : undefined;
	const head = getCurrentSystemMessage(shown);
	if (!head) return changed ? shown : undefined;
	return [head, ...shown.filter((message) => message.role !== "system")];
}

type ToolResult = Extract<Messages[number], { role: "toolResult" }>;

/** Whether the view may show what a private tool's seal closes. */
function opens(seal: PrivateSeal, view: GuardView): boolean {
	const lent =
		seal.soleOwner === undefined || seal.soleOwner === view.soleOwner;
	if (seal.host && view.host && lent) return true;
	// A replayed history counts the host's turn as the primary owner, who may be one of several now.
	if (view.host && view.shared && !lent) return false;
	const whose =
		seal.privateTo === SYSTEM_PRINCIPAL
			? (view.hostOwner ?? seal.privateTo)
			: seal.privateTo;
	return whose !== undefined && whose === (view.own ?? view.reader);
}

/** What a result reads as in the view when it holds memory the view may not show; undefined when it shows. */
function hiddenResult(result: ToolResult, view: GuardView): string | undefined {
	const seal = readSeal(result.details);
	if (seal) return opens(seal, view) ? undefined : HIDDEN_MEMORY;
	const whose = privateTo(result.details);
	if (whose !== undefined)
		return whose === view.reader ? undefined : HIDDEN_MEMORY;
	// A failed exchange too: its call's arguments are what the model wrote from someone's memory.
	if (!view.shared || !isPrivateCall(result.toolName)) return undefined;
	if (view.legacyOwner !== undefined && view.reader === view.legacyOwner)
		return undefined;
	return HIDDEN_UNRECORDED_MEMORY;
}

/**
 * The exchanges the view hides, by their call's id, and what each reads as: those whose result
 * holds memory it may not show, and, in a shared conversation, a memory call no result answers,
 * such as one a stopped turn left, which says nothing of whose memory it wrote. A plugin's private
 * call left so carries the seal of the turn that wrote it, in any conversation. Some providers use
 * an id again or give none, so only a result before the next answer answers a call. What the host's
 * own turn, running since `asked`, was told of calls that hold no person's data it reads on.
 */
function hiddenExchanges(
	messages: Messages,
	view: GuardView,
	asked = messages.length,
): Map<string, string> {
	const hidden = new Map<string, string>();
	for (const [index, message] of messages.entries()) {
		if (message.role !== "toolResult") continue;
		const seal = index > asked ? readSeal(message.details) : undefined;
		if (view.host && seal?.host && seal.privateTo === SYSTEM_PRINCIPAL)
			continue;
		const text = hiddenResult(message, view);
		if (text) hidden.set(message.toolCallId, text);
	}
	const ownTurn =
		view.turnReader !== undefined && view.turnReader === view.reader;
	let answered = new Set<string>();
	for (const message of messages.toReversed()) {
		if (message.role === "toolResult") answered.add(message.toolCallId);
		if (message.role !== "assistant") continue;
		for (const part of message.content) {
			if (part.type !== "toolCall" || answered.has(part.id)) continue;
			if (hidden.has(part.id)) continue;
			const seal = callSeal(part);
			if (seal) {
				if (!opens(seal, view)) hidden.set(part.id, HIDDEN_MEMORY);
			} else if (view.shared && isPrivateCall(part.name) && !ownTurn)
				hidden.set(part.id, HIDDEN_UNRECORDED_MEMORY);
		}
		answered = new Set();
	}
	return hidden;
}

/**
 * An answer whose hidden calls read with placeholder arguments, or undefined when it has none.
 * Each stays a call by its id and name, as every provider expects of a call its result answers.
 */
function withHiddenCalls(
	message: Assistant,
	hidden: ReadonlyMap<string, string>,
): Assistant | undefined {
	let changed = false;
	const content = message.content.map((part) => {
		if (part.type !== "toolCall") return part;
		const text = hidden.get(part.id);
		if (text === undefined) return part;
		changed = true;
		// Pi can put the entire malformed input in argumentsError. Keep only
		// the fields needed to pair and route the call, never parser metadata.
		const { type, id, name, namespace } = part;
		return {
			type,
			id,
			name,
			...(namespace !== undefined && { namespace }),
			arguments: { hidden: text },
		};
	});
	return changed ? { ...message, content } : undefined;
}

/** What a message's projection hides, and whether it is of a turn before the running one. */
interface Projection {
	/** The hidden exchanges' placeholders, by their call's original id. */
	hidden: ReadonlyMap<string, string>;
	/** The calls whose replay pairing goes with their answer's reasoning, by their original id. */
	unpaired: ReadonlySet<string>;
	earlier: boolean;
}

/** One message as the projection allows, or undefined when it needs no change. */
function projectedMessage(
	message: Messages[number],
	{ hidden, unpaired, earlier }: Projection,
): Messages[number] | undefined {
	if (message.role === "assistant") {
		const shown = withHiddenCalls(message, hidden);
		const reasoned = earlier ? withoutReasoning(shown ?? message) : undefined;
		return reasoned ?? shown;
	}
	if (message.role !== "toolResult") return undefined;
	const text = hidden.get(message.toolCallId);
	const id = unpaired.has(message.toolCallId)
		? unpairedCallId(message.toolCallId)
		: message.toolCallId;
	if (text === undefined && id === message.toolCallId) return undefined;
	const owner = privateTo(message);
	return {
		...message,
		toolCallId: id,
		...(text === undefined
			? {}
			: {
					content: [{ type: "text" as const, text }],
					details: owner ? { privateTo: owner } : undefined,
					nestedCalls: undefined,
				}),
	};
}

/**
 * What a shared conversation's compaction may summarize of its history: as no one's turn reads it,
 * without the prompt states, whose memory sections are someone's, and without reasoning, which may
 * restate the memory its turn read. A summary outlives the turns it covers and every later speaker
 * reads it, so it is written from no one's memory. A conversation private to `person` keeps its
 * prompt states and reasoning, and hides only what is someone else's.
 */
export function summaryProjection(
	messages: ContextWithSystemEvent["messages"],
	/** Full exchange history when calls/results straddle a compaction boundary. */
	history: ContextWithSystemEvent["messages"] = messages,
	person?: string,
): ContextWithSystemEvent["messages"] {
	const shared = person === undefined;
	const projection: Projection = {
		hidden: hiddenExchanges(history, { shared, reader: person }),
		unpaired: unpairedCalls(history, shared ? history.length : 0),
		earlier: shared,
	};
	return messages.flatMap((message) =>
		shared && message.role === "system"
			? []
			: [projectedMessage(message, projection) ?? message],
	);
}

/**
 * Has a conversation's compaction summarize its history as `summaryProjection` gives it: a shared
 * one's, or one private to `person`.
 * Pi hands every `session_before_compact` handler, and its own summary after them, the same
 * preparation, so each that reads it later reads the projection.
 */
export function privateCompaction(
	preparation: SessionBeforeCompactEvent["preparation"],
	/** Messages also handed to a custom compactor, such as the kept tail. */
	additionalMessages: ContextWithSystemEvent["messages"] = [],
	person?: string,
): void {
	const history = [
		...preparation.messagesToSummarize,
		...preparation.turnPrefixMessages,
		...additionalMessages,
	];
	preparation.messagesToSummarize = summaryProjection(
		preparation.messagesToSummarize,
		history,
		person,
	);
	preparation.turnPrefixMessages = summaryProjection(
		preparation.turnPrefixMessages,
		history,
		person,
	);
}

/** The same for Pi's own event, whose branch pairs the calls and results the compaction splits. */
export function privateSummary(
	event: Pick<SessionBeforeCompactEvent, "preparation" | "branchEntries">,
	person: string | undefined,
): void {
	const branch = event.branchEntries.flatMap((entry) =>
		entry.type === "message" ? [entry.message] : [],
	);
	privateCompaction(event.preparation, branch, person);
}

/**
 * Projects each model request of a session so it carries no one's memory but the running turn's
 * reader's: a person's memory is theirs per request, never the history's to share. A tool result
 * that drew on the reader's memory, the call whose task's worker read it and the calls that call
 * runs within, records it as theirs, as a memory tool's does; a call merely running beside it does
 * not. A shared conversation's compaction summarizes no one's memory.
 *
 * What it guarantees in a shared conversation: a memory exchange, a memory tool's call and result
 * or a call whose task's worker loaded the reader's memory and its result, paired by the call's id,
 * reaches neither another speaker's request, the host's own turns included, nor a summary: the
 * call's arguments read as `{ hidden: <placeholder> }`, its result as the placeholder. The answers
 * of earlier turns go without the reasoning their provider replays, each provider's as it signs
 * it. Anything else the model writes, into another tool's arguments or its reply, is public: what
 * it carries of a person's memory there reaches whoever reads the conversation.
 */
export function privateMemoryExtension(
	shared: boolean,
	reader: () => string | undefined,
	draws: MemoryDraws,
	/** The running turn as private tools' calls see it; by default its reader's. */
	turn: () => PrivateTurn = () => readerTurn(reader()),
	/** The host's one owner as its roles are now, undefined with none or several; never rejects. */
	soleOwner: () => Promise<string | undefined> = async () => undefined,
): ExtensionFactory {
	return (pi) => {
		/** Whose results a request of the running turn, the host's, showed because they are the one owner. */
		let shownFor: string | undefined;
		// Whatever the turn writes after that may hold them, so it stays as closed.
		const writing = (): PrivateTurn => {
			const running = turn();
			return running.host && shownFor !== undefined
				? { ...running, seal: { ...running.seal, soleOwner: shownFor } }
				: running;
		};
		pi.on("before_agent_start", () => {
			shownFor = undefined;
		});
		sealPrivateCalls(pi, writing, draws, reader);
		// The compaction extension placed through the core's wrapper got the projection already; Pi's
		// own summary, which runs when no extension answers, reads it from here.
		pi.on("session_before_compact", (event) => {
			privateSummary(event, shared ? undefined : turn().own);
		});
		pi.on("context_with_system", async (event) => {
			const { own, host } = turn();
			const memory = reader();
			// Asked at each request, for the roles may have changed since the result was sealed.
			const one =
				host && event.messages.some(asksSoleOwner)
					? await soleOwner()
					: undefined;
			shownFor ??= one;
			const messages = memoryProjection(event.messages, {
				shared,
				reader: memory,
				own,
				host,
				soleOwner: one,
			});
			return messages ? { messages } : undefined;
		});
	};
}
