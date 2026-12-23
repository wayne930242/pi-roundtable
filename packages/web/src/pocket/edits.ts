import { bad } from "../app/api-http.ts";

/** Words of a body, quoted so that they stand there exactly once, and what takes their place. */
export interface PocketEdit {
	old: string;
	new: string;
}

/**
 * `body` with every edit made, or none: each quotes the body as it is before the call, so no two
 * may quote the same words. Whatever no edit quotes stays, whoever wrote it.
 */
export function edited(body: string, edits: readonly PocketEdit[]): string {
	const found = edits.map(({ old, new: words }, at) => {
		const from = old ? body.indexOf(old) : -1;
		if (from < 0)
			throw bad(
				`Edit ${at + 1} does not fit: the note does not say its old text.`,
			);
		if (body.includes(old, from + 1))
			throw bad(
				`Edit ${at + 1} does not fit: the note says its old text more than once. Quote more of it.`,
			);
		return { number: at + 1, from, to: from + old.length, words };
	});
	found.sort((a, b) => a.from - b.from);
	const parts: string[] = [];
	let end = 0;
	let last = 0;
	for (const { number, from, to, words } of found) {
		if (from < end) {
			const [one, two] = [last, number].sort((a, b) => a - b);
			throw bad(
				`Edit ${two} does not fit: edit ${one} quotes some of the same words.`,
			);
		}
		parts.push(body.slice(end, from), words);
		end = to;
		last = number;
	}
	return [...parts, body.slice(end)].join("");
}

/** `body` with a paragraph after its last one. An empty last one stays, for someone may be about to write there. */
export const appended = (body: string, paragraph: string) =>
	body === "" ? paragraph : `${body}\n${paragraph}`;
