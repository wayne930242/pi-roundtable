import { itemLead } from "./pocket-text.ts";

/** A stretch of a changed paragraph: it stays, goes, or comes. */
export interface Part {
	kind: "same" | "cut" | "put";
	text: string;
}

/** Above this many pairs of words the changed middle counts as one change. */
const MOST = 1_000_000;

// A script that writes no spaces is compared by its characters, any other by its words.
const CHARACTER =
	"[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Bopomofo}]";
const WORDS = new RegExp(
	`${CHARACTER}|(?:(?!${CHARACTER})[\\p{L}\\p{M}\\p{N}_'’])+|\\p{Extended_Pictographic}[\\u200d\\ufe0f\\p{Emoji_Modifier}\\p{Extended_Pictographic}]*|\\s+|[^]`,
	"gu",
);
const words = (text: string): string[] => text.match(WORDS) ?? [];

interface Change {
	/** What both texts have before it. */
	same: string;
	cut: string;
	put: string;
}

/** What changes between two texts, each with the text that stays before it; the last may only stay. */
function changesOf(before: string, after: string): Change[] {
	const a = words(before);
	const b = words(after);
	const shorter = Math.min(a.length, b.length);
	let head = 0;
	while (head < shorter && a[head] === b[head]) head += 1;
	let tail = 0;
	while (tail < shorter - head && a.at(-1 - tail) === b.at(-1 - tail))
		tail += 1;
	const cut = a.slice(head, a.length - tail);
	const put = b.slice(head, b.length - tail);
	const found: Change[] = [];
	let open: Change = { same: a.slice(0, head).join(""), cut: "", put: "" };
	const keep = (word: string) => {
		if (open.cut || open.put) {
			found.push(open);
			open = { same: "", cut: "", put: "" };
		}
		open.same += word;
	};
	if (cut.length * put.length > MOST) {
		open.cut = cut.join("");
		open.put = put.join("");
	} else {
		// The longest run of words both have, counted from the end.
		const width = put.length + 1;
		const common = new Uint32Array((cut.length + 1) * width);
		const at = (i: number, j: number) => common[i * width + j] ?? 0;
		for (let i = cut.length - 1; i >= 0; i -= 1)
			for (let j = put.length - 1; j >= 0; j -= 1)
				common[i * width + j] =
					cut[i] === put[j]
						? at(i + 1, j + 1) + 1
						: Math.max(at(i + 1, j), at(i, j + 1));
		let i = 0;
		let j = 0;
		while (i < cut.length || j < put.length)
			if (i < cut.length && j < put.length && cut[i] === put[j]) {
				keep(cut[i] ?? "");
				i += 1;
				j += 1;
			} else if (
				i < cut.length &&
				(j === put.length || at(i + 1, j) >= at(i, j + 1))
			) {
				open.cut += cut[i];
				i += 1;
			} else {
				open.put += put[j];
				j += 1;
			}
	}
	for (const word of a.slice(a.length - tail)) keep(word);
	return [...found, open];
}

/** A stretch that stays between two larger changes, such as one character both happen to have, joins them. */
function joined(changes: readonly Change[]): Change[] {
	const all: Change[] = [];
	for (const next of changes) {
		const last = all.at(-1);
		const size = ({ cut, put }: Change) => Math.max(cut.length, put.length);
		if (
			last &&
			size(next) > 0 &&
			next.same.length <= Math.min(size(last), size(next))
		)
			all[all.length - 1] = {
				same: last.same,
				cut: last.cut + next.same + next.cut,
				put: last.put + next.same + next.put,
			};
		else all.push(next);
	}
	return all.length < changes.length ? joined(all) : all;
}

/**
 * How one paragraph becomes another, in pieces a person can read. What stands before the text of a
 * list's item, and the end of a line, are the paragraph's form and are left out where both have it.
 */
export function changeParts(before: string, after: string): Part[] {
	const lead = itemLead(before);
	const from = lead === itemLead(after) ? lead.length : 0;
	const text = (raw: string) => raw.slice(from).replace(/\r$/, "");
	return joined(changesOf(text(before), text(after)))
		.flatMap(({ same, cut, put }): Part[] => [
			{ kind: "same", text: same },
			{ kind: "cut", text: cut },
			{ kind: "put", text: put },
		])
		.filter((part) => part.text !== "");
}
