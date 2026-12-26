import type {
	ContextWithSystemEvent,
	ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import {
	callSeal,
	type HelperPrivacy,
	isMarkedPrivate,
	isPrivateHelper,
	joinedSeal,
	type PrivateSeal,
	readSeal,
} from "../../domain/private-tools.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import type { MemoryDraws } from "./memory-draws.ts";
import type { GuardView } from "./private-memory.ts";

type Message = ContextWithSystemEvent["messages"][number];

/** The running turn as the calls of private tools see it. */
export interface PrivateTurn {
	privateReport?: boolean;
	helperKinds?: HelperPrivacy;
	/** The principal whose private results the turn reads; undefined for no one's. */
	own: string | undefined;
	/** Whether the turn is the host's own, which reads the results marked for it. */
	host: boolean;
	/** What a call records that ended before its tool could: it holds only what the turn wrote. */
	seal: PrivateSeal;
}

/** Whether the view may show what a private tool's seal closes. */
export function opens(seal: PrivateSeal, view: GuardView): boolean {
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

type User = Extract<Message, { role: "user" }>;
interface SealedReport {
	id: string;
	seal: PrivateSeal;
	content: User["content"];
}
/** The user-role entry keeps a neutral marker. Only a projected request opens its report. */
export function reportOf(message: Message) {
	return message.role === "user"
		? (message as User & { helperReport?: SealedReport }).helperReport
		: undefined;
}

/** The turn of a session that names only its reader. */
export function readerTurn(reader: string | undefined): PrivateTurn {
	return {
		own: reader,
		host: false,
		seal: {
			...(reader === undefined ? {} : { privateTo: reader }),
			sealed: true,
		},
	};
}

/** Whether the message holds something the host's turn reads for the host's one owner alone. */
export function asksSoleOwner(message: Message): boolean {
	if (message.role === "toolResult")
		return readSeal(message.details)?.soleOwner !== undefined;
	return (
		message.role === "assistant" &&
		message.content.some(
			(part) =>
				part.type === "toolCall" && callSeal(part)?.soleOwner !== undefined,
		)
	);
}

/** A result's details with the seals on them, beside what they said of whose they are. */
// pi-lens-ignore: no-unknown-parameters — a tool result's details are whatever its tool returned
function sealedDetails(details: unknown, seals: readonly PrivateSeal[]) {
	const held =
		typeof details === "object" && details !== null
			? (details as Record<string, unknown>)
			: {};
	// What the details said of who may read them counts only as part of the joined seal.
	const {
		privateTo,
		host: _host,
		soleOwner: _soleOwner,
		sealed: _sealed,
		...rest
	} = held;
	const before =
		readSeal(held) ??
		(typeof privateTo === "string"
			? readSeal({ privateTo, sealed: true })
			: undefined);
	return {
		...rest,
		...[...(before ? [before] : []), ...seals].reduce(joinedSeal),
	};
}

/** The message with a seal on each private call and result that has none yet; undefined for no change. */
function sealedMessage(
	message: Message,
	seal: PrivateSeal,
	helperCalls: Set<string>,
	kinds?: HelperPrivacy,
): Message | undefined {
	if (message.role === "assistant") {
		helperCalls.clear();
		let changed = false;
		const content = message.content.map((part) => {
			if (part.type !== "toolCall") return part;
			if (isPrivateHelper(part.name, part.arguments, kinds))
				helperCalls.add(part.id);
			else if (!isMarkedPrivate(part.name)) return part;
			if (callSeal(part)) return part;
			changed = true;
			return { ...part, seal };
		});
		return changed ? { ...message, content } : undefined;
	}
	if (message.role !== "toolResult" || readSeal(message.details))
		return undefined;
	// The record of a call that ran a private tool inside its own keeps that call's arguments.
	const names = [
		message.toolName,
		...(message.nestedCalls?.calls ?? []).map((call) => call.name),
	];
	if (!names.some(isMarkedPrivate) && !helperCalls.has(message.toolCallId))
		return undefined;
	return { ...message, details: sealedDetails(message.details, [seal]) };
}

/**
 * Records in the history whose data the private tools' calls hold, however each ended, so that it
 * stays hidden from everyone else once the tools' names are marked no longer. A call that ran a
 * private tool within it, directly or through a worker, holds what that tool's call holds.
 */
export function sealPrivateCalls(
	pi: ExtensionAPI,
	turn: () => PrivateTurn,
	draws: MemoryDraws,
	/** Whose memory the turn reads, which a call that drew on it holds too. */
	reader: () => string | undefined,
): void {
	pi.on("tool_execution_start", (event) => {
		draws.start(event.toolCallId, event.parentToolCallId);
	});
	pi.on("tool_result", (event) => {
		const inner = draws.takeSeal(event.toolCallId);
		const whose = draws.end(event.toolCallId) ? reader() : undefined;
		const details = "details" in event ? event.details : undefined;
		const seals = inner ? [inner] : [];
		// A turn of the host that has read its one owner's data may quote it in any call, so what a tool
		// left to the host's turns is theirs only while that owner is the one.
		const held = readSeal(details);
		const { soleOwner } = turn().seal;
		if (held?.host && soleOwner !== undefined)
			seals.push({ ...held, soleOwner });
		// The tool ran, but another extension dropped whose data it read: no one's to read.
		if (isMarkedPrivate(event.toolName) && !held) seals.push({ sealed: true });
		if (seals.length === 0 && !held)
			return whose === undefined
				? undefined
				: {
						details: {
							...(typeof details === "object" && details !== null
								? details
								: {}),
							privateTo: whose,
						},
					};
		if (whose !== undefined) seals.push({ privateTo: whose, sealed: true });
		return seals.length === 0
			? undefined
			: { details: sealedDetails(details, seals) };
	});
	pi.on("tool_execution_end", (event) => {
		const seal =
			readSeal(event.result?.details) ??
			(isMarkedPrivate(event.toolName) ? turn().seal : undefined);
		if (seal) draws.sealed(seal, event.parentToolCallId);
	});
	// A schema failure has a result but no tool execution or result details.
	const helperCalls = new Set<string>();
	pi.on("message_end", (event) => {
		const { seal, privateReport, helperKinds } = turn();
		if (privateReport && event.message.role === "user") {
			const helperReport: SealedReport = {
				id: crypto.randomUUID(),
				seal,
				content: event.message.content,
			};
			const message = {
				...event.message,
				content: "(Private helper report.)",
				helperReport,
			};
			return { message };
		}
		const message = sealedMessage(
			event.message,
			seal,
			helperCalls,
			helperKinds,
		);
		return message ? { message } : undefined;
	});
}
