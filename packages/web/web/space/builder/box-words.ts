import type { TalkAsk } from "../../../src/api-types.ts";
import type { SentWords } from "../device.ts";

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
	const from = text.trimStart();
	if (from.startsWith(sent)) return from.slice(sent.length).trimStart();
	if (!isIn(text, sent)) return text;
	const [before = "", ...after] = `\n${text}\n`.split(`\n${sent}\n`);
	return joined(before.slice(1), after.join(`\n${sent}\n`).slice(0, -1));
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
	const left = sent.in(text).reduce(beyond, text);
	const open = doubts.filter(({ body }) => !sent.took(body.requestId));
	return { ...(left && { text: left }), ...(open.length && { doubts: open }) };
}
export const isHeld = ({ text = "" }: Kept) => text.trim() !== "";
