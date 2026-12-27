import type {
	PocketNote,
	PocketSuggestion,
	PocketTask,
} from "../../src/api-types.ts";
import { type Held, known, pending, wordsOf } from "./pocket-held.ts";
import { beside } from "./pocket-join.ts";
import { linesAfter, type Words } from "./pocket-merge.ts";

// A note as the notebook holds it (`Entry`) and as a view draws it (`Paper`).

export interface Paper extends Words {
	id: string;
	vault?: NonNullable<PocketNote["vault"]>;
	/** The server's, 0 until it has the note. */
	version: number;
	archived: boolean;
	/** `unsent`: out of reach, it goes out later; `refused`: too long; `clash`: `theirs` differs. */
	state: "saved" | "saving" | "unsent" | "refused" | "clash";
	/** False when the device has no room for a copy: closing the page would lose it. */
	kept: boolean;
	createdAt: string;
	tasks: PocketTask[];
	/** The knight invited to the note, whether its model reads the note now, and whether there is no such model. */
	knight: string | null;
	looking: boolean;
	unable: boolean;
	/** What waits for an answer, each at the line of `body` its paragraph stands at. */
	suggestions: readonly PocketSuggestion[];
	/** The other text of a `clash`, whether it was written on this device, on another page, and else the knight who wrote it. */
	theirs?: Words;
	here?: boolean;
	by?: string;
}
export interface View {
	archived?: boolean;
	q?: string;
}

/** What the notebook keeps of a note while the page is open. */
export interface Entry {
	held: Held;
	kept: boolean;
	/** Some of its words are from before a logout, so none of them go to the device until it is saved. */
	old?: boolean;
	/** It was written here since the wall took its order: it stays drawn past what was read of the wall. */
	own: boolean;
	/** The last try did not bring it to the server. */
	failed: boolean;
	/** The server will not take these words, so they are not sent again by themselves. */
	refused?: boolean;
	composing: boolean;
	/** What arrived while a word was being composed. */
	later?: PocketNote | undefined;
	/** It is to be sent now, not when the typing rests. */
	due: boolean;
	timer?: ReturnType<typeof setTimeout> | undefined;
	/** What is on its way: false in the end when the server was out of reach. */
	running?: Promise<boolean> | undefined;
	paper?: Paper | undefined;
	/** The suggestions answered here: a page of notes read before the server knew brings none of them back. */
	answered: Set<string>;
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
	own: false,
	failed: false,
	composing: false,
	due: false,
	answered: new Set(),
});

const NONE: readonly PocketSuggestion[] = [];
/** The suggestions the server made for its text, in the words that stand here now: one whose paragraph was written on is left out. */
function placed({ held, answered }: Entry): readonly PocketSuggestion[] {
	const { base, words } = held;
	if (!base?.knight || !base.suggestions.length || beside(held)) return NONE;
	const lines = words.body.split("\n");
	const to =
		base.body === words.body ? undefined : linesAfter(base.body, words.body);
	return base.suggestions.flatMap((one) => {
		const at = to ? to[one.at] : one.at;
		return at === undefined || lines[at] !== one.before || answered.has(one.id)
			? []
			: [{ ...one, at }];
	});
}

/** The note as a view draws it: the same object until the note changes. */
export function paperOf(one: Entry): Paper {
	const { held } = one;
	const note = known(held);
	const other = beside(held);
	one.paper ??= {
		id: held.id,
		version: note?.version ?? 0,
		...held.words,
		...(note?.vault && { vault: note.vault }),
		archived: held.archived,
		state: other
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
		unable: note?.unable ?? false,
		suggestions: placed(one),
		...(other && { theirs: wordsOf(other), here: !held.theirs }),
		...(held.theirs?.changedBy && { by: held.theirs.changedBy }),
	};
	return one.paper;
}
