import { createContext, useMemo, useRef } from "react";

/** What the list a reply stands in can do to bring the message it replies to into view. */
export interface Reader {
	/** Reads the page of messages before the first one shown; false when there is none, or it could not be read, and `busy` while another page is on its way. */
	older(): Promise<boolean | "busy">;
	/** Scrolls the list so the row stands in view, where the list has a say in its own scrolling. */
	show?(row: HTMLElement): void;
}

/** The list around a reply; without one only the messages already shown can be reached. */
export const ReaderContext = createContext<Reader | undefined>(undefined);

const toMiddle = (row: HTMLElement) =>
	row.scrollIntoView?.({ block: "center" });

/** A list's reader for `ReaderContext`: one object for the life of the list, that acts as the list is now. */
export function useReader(reader: Reader): Reader {
	const latest = useRef(reader);
	latest.current = reader;
	return useMemo(
		() => ({
			older: () => latest.current.older(),
			show: (row) => (latest.current.show ?? toMiddle)(row),
		}),
		[],
	);
}

/** How long a message that was jumped to stays lit. */
const LIT_MS = 1600;
/** How often a page that was read is waited for before the list counts as at its start. */
const TRIES = 20;
/** The pause before a list that is reading a page already is asked again. */
const BUSY_MS = 100;

/** The next time the page is drawn, or a moment later where nothing paints. */
const drawn = () =>
	new Promise<void>((done) => {
		const timer = setTimeout(done, 100);
		requestAnimationFrame(() => {
			clearTimeout(timer);
			done();
		});
	});

/** Where the scroller has to stand for the row to be in its middle; a row taller than the view starts at its top. */
export function middleOf(box: HTMLElement, row: HTMLElement): number {
	const at = row.getBoundingClientRect();
	const over = Math.max(0, box.clientHeight - at.height) / 2;
	return box.scrollTop + at.top - box.getBoundingClientRect().top - over;
}

/**
 * Brings the message with this number into view in the list that holds `from`, reading older pages
 * until it is there, and lights it a moment; false when the list ends without it. A list that left
 * the page meanwhile has nothing more to say.
 */
export async function showMessage(
	from: HTMLElement,
	id: number,
	reader: Reader | undefined,
): Promise<boolean> {
	// The list itself is drawn anew when its full version loads; what holds it stays.
	const list = from.closest(".messages")?.parentElement;
	if (!list) return false;
	const rowOf = () =>
		list.querySelector<HTMLElement>(`[data-mid="${Number(id)}"]`);
	const firstOf = () =>
		Number(list.querySelector<HTMLElement>("[data-mid]")?.dataset.mid ?? 0);
	for (let seen = Number.POSITIVE_INFINITY, tries = 0; !rowOf(); ) {
		const first = firstOf();
		if (first <= id) return false;
		if (first < seen) {
			seen = first;
			tries = 0;
		} else if (++tries > TRIES) return false;
		const read = await reader?.older();
		if (!read) return false;
		if (read === "busy") {
			tries = 0;
			await new Promise((done) => setTimeout(done, BUSY_MS));
		} else await drawn();
		if (!list.isConnected) return true;
	}
	const show = () => {
		const row = rowOf();
		if (row) (reader?.show ?? toMiddle)(row);
		return row;
	};
	show();
	// Rows out of view have an estimated height until they are drawn, so it is put right once they are.
	await drawn();
	const row = show();
	if (!row) return true;
	row.focus({ preventScroll: true });
	row.dataset.lit = "";
	setTimeout(() => delete row.dataset.lit, LIT_MS);
	return true;
}
