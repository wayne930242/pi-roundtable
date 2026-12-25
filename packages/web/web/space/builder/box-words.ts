import type { TalkAsk } from "../../../src/api-types.ts";
import { type SentWords, withoutLines } from "../device.ts";

// What stands in the box of a talk, as the device keeps it.

/** A request whose answer is not known, and the row that was the last one before it. */
interface Doubt {
	body: TalkAsk;
	after: string | null;
}
export interface Kept {
	text?: string;
	/** More than one only when several pages of this login sent words. */
	doubts?: Doubt[];
}

const joined = (...texts: string[]): string =>
	texts.filter((one) => one.trim()).join("\n");
const isIn = (text: string, lines: string) =>
	`\n${text}\n`.includes(`\n${lines}\n`);

/**
 * What is left of the box once `sent` was taken: what he typed on after it, what other pages had
 * beside it, or all of it if he changed it.
 */
export function beyond(text: string, sent: string): string {
	const left = withoutLines(text, sent.length, (lines) => lines === sent);
	if (left !== undefined) return left;
	const from = text.trimStart();
	return from.startsWith(sent) ? from.slice(sent.length).trimStart() : text;
}

/** The words of several pages stand in the box together, and the same words once. */
export function join(copies: readonly Kept[]): Kept {
	const texts = copies.flatMap(({ text }) => (text?.trim() ? [text] : []));
	const text = joined(
		...texts.filter(
			(one, at) =>
				!texts.some(
					(other, by) =>
						isIn(other, one) && (other !== one ? at !== by : by < at),
				),
		),
	);
	const doubts = copies
		.flatMap(({ doubts = [] }) => doubts)
		.filter(
			({ body }, at, all) =>
				all.findIndex((one) => one.body.requestId === body.requestId) === at,
		);
	return { ...(text && { text }), ...(doubts.length && { doubts }) };
}
/** The box without the words that another page sent. */
export function without(
	{ text = "", doubts = [] }: Kept,
	sent: SentWords,
): Kept {
	const open = doubts.filter(({ body }) => !sent.took(body.requestId));
	const taken = doubts.flatMap((one) => (open.includes(one) ? [] : one.body));
	const left = sent.outOf(
		taken.reduce((left, { text }) => beyond(left, text), text),
		taken.map(({ requestId }) => requestId),
	);
	return { ...(left && { text: left }), ...(open.length && { doubts: open }) };
}
export const isHeld = ({ text = "" }: Kept) => text.trim() !== "";
