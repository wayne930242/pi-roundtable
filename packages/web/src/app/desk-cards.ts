import type { ApprovedBy, PromptWait } from "pi-roundtable";
import type {
	CardAnswer,
	ClosedCard,
	PromptOutcome,
	RefusalCode,
} from "../api-types.ts";

import type { Answerer, Ended, Open, OwnerDeskOptions } from "./desk-types.ts";

export function keepCard(options: OwnerDeskOptions, card: ClosedCard): void {
	const { closed, logger } = options;
	if (!closed) return;
	const failed = (error: unknown) =>
		logger.warn({ room: card.room, err: error }, "a card was not kept");
	try {
		Promise.resolve(closed(card)).catch(failed);
	} catch (error) {
		failed(error);
	}
}

/** What a card tells a turn that may stop waiting, and how long it waits first; nothing without a `wait`. */
export function pendingOf(wait: PromptWait | undefined): {
	pending?: "pending";
	graceMs?: number;
} {
	if (!wait) return {};
	return {
		pending: "pending",
		...(wait.graceMs === undefined ? {} : { graceMs: wait.graceMs }),
	};
}

export const outcomeOf = (ended: Ended): PromptOutcome => {
	if (ended.type === "approval")
		return ended.approved ? "approved" : "declined";
	return ended.type === "cancel" ? "declined" : "answered";
};

/** What a question card was answered, in the shape the history keeps. */
export function answerOf(ended: Ended): CardAnswer | undefined {
	if (ended.type === "answer") return { kind: "ask", answer: ended.answer };
	if (ended.type === "answers")
		return {
			kind: "questionnaire",
			answers: ended.answer.answers.map((one) => one ?? null),
			...(ended.answer.note ? { note: ended.answer.note } : {}),
		};
	return undefined;
}

/** Do not reinterpret an in-flight choice as a late answer after grace. */
export async function checkedDecision(
	open: Open,
	approved: boolean,
	by: Answerer,
	current: () => boolean,
): Promise<RefusalCode | undefined> {
	const { frame, admitNow, guardDecision } = open;
	const valid = () => current() && open.frame === frame;
	let accepted = false;
	const commit = () => {
		if (!valid()) return;
		open.end({ type: "approval", approved }, by);
		accepted = true;
	};
	try {
		if (admitNow && (await admitNow(approvedBy(by))) !== true)
			return "forbidden";
		if (!valid()) return "unknown_prompt";
		if (guardDecision) await guardDecision(approvedBy(by), commit);
		else commit();
	} catch {
		if (!accepted) return "forbidden";
	}
	if (!accepted) return valid() ? "forbidden" : "unknown_prompt";
}

/** Do not write a receipt until this particular press has been admitted. */
export function lateApproval(
	open: Open,
	check: NonNullable<PromptWait["approveLate"]>,
	current: () => boolean,
): NonNullable<Open["approveLate"]> {
	return async (by) => {
		let text: string | undefined;
		try {
			text = await check(
				{
					kind: "approval",
					approved: true,
					prompt: open.frame.id,
					by: by.name,
					approvedBy: approvedBy(by),
				},
				current,
			);
		} catch {
			return "forbidden";
		}
		if (!current()) return "unknown_prompt";
		if (typeof text !== "string") return "forbidden";
		open.end({ type: "approval", approved: true }, by, undefined, text);
	};
}

export function approvedBy(by: Answerer): ApprovedBy {
	return {
		principalId: by.principalId,
		speakerId: by.speakerId,
		name: by.name,
		...(by.tier === "owner" ? { owner: true as const } : {}),
	};
}
