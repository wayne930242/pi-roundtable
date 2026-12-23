import { CHECK } from "../../src/pocket/preview.ts";
import type { PocketBook } from "./pocket-book.ts";
import { wordsOf } from "./pocket-held.ts";
import { linesAfter, mergeText } from "./pocket-merge.ts";
import { tick } from "./pocket-text.ts";

// A view changes the text it drew, and by the time of a press the note may read otherwise: words of
// another card, or ones that arrived. So what a view changed is written into the note as it reads
// now, unsent words included, and never the whole text it holds.

/** Writes what `next` changed of `drawn` into the note. */
export function writeBody(
	book: PocketBook,
	id: string,
	drawn: string,
	next: string,
): void {
	const now = book.paper(id);
	if (!now) return;
	const body = mergeText(drawn, next, now.body);
	// The same paragraph was written on at both places: the other text stays as a note of its own.
	if (body === undefined) book.add(now.body, wordsOf(now));
	book.edit(id, { body: body ?? next });
}

/** Whether the item on a line is ticked; nothing for a line that is no item. */
function ticked(body: string, line: number): boolean | undefined {
	const mark = CHECK.exec(body.split("\n")[line] ?? "")?.[2];
	return mark === undefined ? undefined : mark !== " ";
}

/** Ticks or unticks the item that is drawn on a line of `drawn`, wherever it stands now. */
export function tickItem(
	book: PocketBook,
	id: string,
	drawn: string,
	line: number,
): void {
	const now = book.paper(id)?.body;
	if (now === undefined) return;
	const at = linesAfter(drawn, now)[line];
	// One that was ticked elsewhere meanwhile is as the person wants it.
	if (at === undefined || ticked(now, at) !== ticked(drawn, line)) return;
	book.edit(id, { body: tick(now, at) });
}
