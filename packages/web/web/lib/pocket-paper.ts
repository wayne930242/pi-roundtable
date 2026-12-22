import type {
	PocketNote,
	PocketSuggestion,
	PocketTask,
} from "../../src/api-types.ts";
import { type Held, known, pending, wordsOf } from "./pocket-held.ts";
import type { Words } from "./pocket-merge.ts";

// A note as the notebook holds it (`Entry`) and as a view draws it (`Paper`).

export interface Paper extends Words {
	id: string;
	archived: boolean;
	/** `unsent`: out of reach, it goes out later; `refused`: too long; `clash`: `theirs` differs. */
	state: "saved" | "saving" | "unsent" | "refused" | "clash";
	/** False when the device has no room for a copy: closing the page would lose it. */
	kept: boolean;
	createdAt: string;
	tasks: PocketTask[];
	/** What the server says of the knight invited to the note, for the part that shows it. */
	knight: string | null;
	looking: boolean;
	suggestions: PocketSuggestion[];
	theirs?: Words;
}
export interface View {
	archived?: boolean;
	q?: string;
}

/** What the notebook keeps of a note while the page is open. */
export interface Entry {
	held: Held;
	kept: boolean;
	failed: boolean;
	composing: boolean;
	/** What arrived while a word was being composed. */
	later?: PocketNote | undefined;
	/** It is to be sent now, not when the typing rests. */
	due: boolean;
	timer?: ReturnType<typeof setTimeout> | undefined;
	running?: Promise<void> | undefined;
	paper?: Paper | undefined;
}

const TITLE_BYTES = 512;
const BODY_BYTES = 64 * 1024;

const bytes = (text: string) => new TextEncoder().encode(text).length;
/** Whether the server takes a note of these words. */
export const fits = ({ title, body }: Words): boolean =>
	bytes(title) <= TITLE_BYTES &&
	bytes(body) <= BODY_BYTES &&
	!/\0/.test(title + body);

export const entry = (held: Held): Entry => ({
	held,
	kept: true,
	failed: false,
	composing: false,
	due: false,
});
export const stamp = (held: Held) => held.base?.updatedAt ?? held.at;

/** The note as a view draws it: the same object until the note changes. */
export function paperOf(one: Entry): Paper {
	const { held } = one;
	const note = known(held);
	one.paper ??= {
		id: held.id,
		...held.words,
		archived: held.archived,
		state: held.theirs
			? "clash"
			: !pending(held)
				? "saved"
				: !fits(held.words)
					? "refused"
					: one.failed
						? "unsent"
						: "saving",
		kept: one.kept,
		createdAt: note?.createdAt ?? held.at,
		tasks: note?.tasks ?? [],
		knight: note?.knight ?? null,
		looking: note?.looking ?? false,
		suggestions: note?.suggestions ?? [],
		...(held.theirs && { theirs: wordsOf(held.theirs) }),
	};
	return one.paper;
}
