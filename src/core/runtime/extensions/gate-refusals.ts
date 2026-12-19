import type {
	HeldCall,
	PendingConfirmation,
} from "../../domain/conversation.ts";
import type { HoldRefusal } from "../../domain/progress.ts";
import {
	type OwnerIdentity,
	ownerWords,
} from "../../identity/owner-identity.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type {
	ApprovalDetails,
	ApprovedBy,
} from "../../interactions/prompts.ts";
import { mayApproveNamed } from "./held-calls.ts";
import { mayRelease, pinRequester, speakerOnly } from "./original-speaker.ts";

/**
 * The speaker of a turn as the gate records them; `name` is what an approval by their message is
 * attributed to, and `tier` tells whether they approve as an owner.
 */
export type SpeakerRef = Pick<Speaker, "id" | "principalId"> & {
	name?: string;
	tier?: Speaker["tier"];
};

/** A call an approval released, and who gave it, when that is known. */
export interface Release {
	call: HeldCall;
	/** Who requested the call, not necessarily who approved it. */
	requester?: string;
	by?: ApprovedBy;
	/** The id of the card whose approval released the call, when one did. */
	prompt?: string;
}

/** What a call needs of the gate: nothing, a hold, or a release that spends an approval. */
export type Needing =
	| {
			held: HeldCall;
			/** A pending personal hold this turn could not release. Do not offer a replacement card. */
			reserved?: true;
			copy?: NonNullable<ApprovalDetails["copy"]>;
			/** Aborts when the plugin withdraws the call; see `HoldDescription`. */
			supersede?: AbortSignal;
			/** Called when the call's card is declined; see `HoldDescription`. */
			onDeclined?: () => void | Promise<void>;
	  }
	| { released: Release };

/** A speaker as an approver; undefined without one. */
export function approverOf(
	speaker: SpeakerRef | undefined,
): ApprovedBy | undefined {
	if (!speaker) return undefined;
	return {
		principalId: speaker.principalId,
		speakerId: speaker.id,
		name: speaker.name ?? speaker.id,
		...(speaker.tier === "owner" ? { owner: true as const } : {}),
	};
}

/** What a turn waiting on a call its plugin withdrew is told: the call did not run and no approval will run it. */
export function withdrawn(call: HeldCall): {
	reason: string;
	refused: "withdrawn";
} {
	return {
		reason: `This action was withdrawn before it was approved: it would ${call.action}. It did not run, and an approval of it will not run it. Do not retry it; go on without it, or tell the owner it is no longer needed.`,
		refused: "withdrawn",
	};
}

/** What a turn is told when its card is left open and the call did not run. */
export function awaitingText(addressee: OwnerIdentity, call: HeldCall): string {
	const o = ownerWords(addressee);
	return `Awaiting ${o.name}'s approval: this would ${call.action}. Its card stays open, and the call did not run. Do not retry it or ask again in this turn. End your turn now: say briefly that you are waiting for ${o.his} approval on the card. When ${o.he} answers, a new turn tells you.`;
}

/** What a turn is told when its call was declined on its card. */
export function declinedText(addressee: OwnerIdentity, call: HeldCall): string {
	const o = ownerWords(addressee);
	return `${o.name} declined this on its approval card: it would ${call.action}. Do not retry it; go on without it, or ask ${o.him} what ${o.he} wants instead.`;
}

/**
 * Tells the plugin that held a call that its card was declined (`HoldDescription.onDeclined`).
 * The call is refused whatever the plugin does, so what its hook throws or rejects with is ignored.
 */
export function notifyDeclined(
	onDeclined: (() => void | Promise<void>) | undefined,
): void {
	if (!onDeclined) return;
	try {
		Promise.resolve(onDeclined()).catch(() => undefined);
	} catch {
		// A hook that throws changes nothing: the call is refused already.
	}
}

/**
 * The refusal of a call declined on its card the turn was still waiting on: ends the plugin's
 * watch of the call, tells it through `onDeclined`, and gives the turn the text and the reason.
 */
export function declinedRefusal(
	addressee: OwnerIdentity,
	call: HeldCall,
	watch: { end(): void } | undefined,
	onDeclined: (() => void | Promise<void>) | undefined,
): { reason: string; refused: "declined" } {
	watch?.end();
	notifyDeclined(onDeclined);
	return { reason: declinedText(addressee, call), refused: "declined" };
}

/** The text for a held call that the speaker's own message confirms. */
export function askSpeaker(addressee: OwnerIdentity, call: HeldCall): string {
	const o = ownerWords(addressee);
	return `Held for ${o.name}'s confirmation: this would ${call.action}. Do not retry it in this turn. Tell ${o.him} exactly what will happen and ask ${o.him} to confirm; once ${o.he} agrees in ${o.his} next message, make the same call with the same input and it runs.`;
}

/**
 * For a call that names approvers the speaker is neither among nor an owner of: the text that
 * tells the model the truth about it, from the names of those who may approve; undefined when
 * the speaker may.
 */
export function unlessNamed(
	call: HeldCall,
	speaker: SpeakerRef | undefined,
	addressee: OwnerIdentity,
	isPrivate: boolean,
): ((names: string[], missing: boolean) => string) | undefined {
	if (speakerOnly(call) && !mayRelease(call, speaker?.principalId, speaker))
		return () =>
			`This call did not run: it would ${call.action}. Only the original speaker can approve it if eligible. Do not ask anyone else to confirm. If that person cannot be verified, a fresh request is required.`;
	if (!call.approverIds || mayApproveNamed(speaker, call)) return undefined;
	const o = ownerWords(addressee);
	const anyone = (call.approverIds?.length ?? 0) > 0;
	return (names, missing) => {
		// Names that could not be read still leave the people the tool named.
		const named =
			names.length === 0 && anyone
				? ["the people named for it"]
				: missing
					? [...names, "others named for it"]
					: names;
		const who = orList([...named, "an owner"]);
		const approval = `Only ${who} can approve it.`;
		if (isPrivate)
			return `Held, and ${o.name} cannot approve it here: this would ${call.action}. ${approval} A private conversation can only be answered by its person, so it stays held and nothing ${o.he} says here releases it. Do not retry it, and do not ask ${o.him} to confirm it or to say yes. Tell ${o.him} plainly that it was not done and needs ${who}.`;
		return `Held, and ${o.name} cannot approve it: this would ${call.action}. ${approval} Do not retry it in this turn, and do not ask ${o.name} to confirm it. Tell ${o.him} plainly that it was not done, and ask ${who} to confirm in this channel; once one of them agrees in a message, make the same call with the same input and it runs.`;
	};
}

/** The names of the principals, as far as they are known; ids are never shown. `missing` says some could not be read. */
export async function namesOf(
	nameOf: ((principalId: string) => Promise<string | undefined>) | undefined,
	principalIds: readonly string[],
): Promise<{ names: string[]; missing: boolean }> {
	if (!nameOf) return { names: [], missing: principalIds.length > 0 };
	const names = await Promise.all(
		[...new Set(principalIds)].map(async (id) => {
			try {
				return await nameOf(id);
			} catch {
				return undefined;
			}
		}),
	);
	return {
		names: [...new Set(names.filter((name): name is string => !!name))],
		missing: names.some((name) => !name),
	};
}

/**
 * New holds belong to this turn's speaker. Preserve the original requester on retained calls.
 */
export function remembered(
	current: PendingConfirmation | undefined,
	kept: PendingConfirmation | undefined,
	selectionId: string,
	speaker: SpeakerRef | undefined,
	call: HeldCall,
): PendingConfirmation {
	let pending = current;
	if (pending && pending === kept) {
		const previous = pending.principalId;
		pending = {
			...pending,
			calls: pending.calls.map((c) => pinRequester(c, previous)),
		};
		pending.selectionId = selectionId;
		pending.heldAt = new Date();
		delete pending.speakerId;
		delete pending.principalId;
		if (speaker) {
			pending.speakerId = speaker.id;
			pending.principalId = speaker.principalId;
		}
	}
	pending ??= {
		selectionId,
		heldAt: new Date(),
		calls: [],
		...(speaker
			? {
					speakerId: speaker.id,
					principalId: speaker.principalId,
				}
			: {}),
	};
	if (
		!pending.calls.some((c) => c.tool === call.tool && c.input === call.input)
	)
		pending.calls.push(call);
	return pending;
}

/** "a", "a or b", "a, b or c". */
function orList(items: readonly string[]): string {
	const last = items.at(-1);
	if (items.length < 2 || last === undefined) return items.join("");
	return `${items.slice(0, -1).join(", ")} or ${last}`;
}

/**
 * Decides for a held call whether the server approves it without a card, and says who approved
 * it when it does; see `yoloApprover`. `card.speakerOnly` is true when the call's card is the
 * speaker's alone. It must change nothing but its own record of the approval.
 */
export type AutoApprover = (
	call: HeldCall,
	card: { speakerOnly: boolean },
) => ApprovedBy | undefined;

/** What `ConfirmationGate.decide` answers for a call; an empty answer lets the call run. */
export interface GateDecision {
	reason?: string;
	approvedOnCard?: true;
	/** Who approved the call, when it was held and a surface or a confirming message said who. */
	approvedBy?: ApprovedBy;
	/** The id of the card whose approval released the call, in this turn or answered late; absent for a call a message confirmed. */
	approvedPrompt?: string;
	/** Why a hold refused the call, for a surface that tells that from a failure; absent when it ran or the turn stopped. */
	refused?: HoldRefusal;
}
