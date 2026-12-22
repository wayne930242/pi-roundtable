import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { store, useSelector } from "./app-store.ts";
import { useShown } from "./pane.ts";
import type { PocketBook } from "./pocket-book.ts";
import type { Paper } from "./pocket-paper.ts";

// An invited knight reads a note only while a page has it open, so the page tells the server when
// that is so and when there are new words to read. The server decides whether anything is read.

/** How long the typing rests before the knight may read what was typed. */
const REST_MS = 1200;
/** A glance at another tab is shorter than this. */
const AWAY_MS = 2000;

/** Whether the person is with this page: its tab is in front, or was a moment ago. */
function useHere(): boolean {
	const [here, setHere] = useState(() => document.visibilityState !== "hidden");
	useEffect(() => {
		let away: ReturnType<typeof setTimeout> | undefined;
		const follow = () => {
			clearTimeout(away);
			if (document.visibilityState === "hidden")
				away = setTimeout(() => setHere(false), AWAY_MS);
			else setHere(true);
		};
		// Nothing drawn later would run in a page that goes away.
		const leave = () => flushSync(() => setHere(false));
		document.addEventListener("visibilitychange", follow);
		window.addEventListener("pageshow", follow);
		window.addEventListener("pagehide", leave);
		return () => {
			clearTimeout(away);
			document.removeEventListener("visibilitychange", follow);
			window.removeEventListener("pageshow", follow);
			window.removeEventListener("pagehide", leave);
		};
	}, []);
	return here;
}

/** Lets the knight beside an open note look at it: when it opens, when new words were saved and the typing rests, and no longer than it is in view. */
export function useLooking(book: PocketBook, paper: Paper): void {
	const { id, version, title, body, state, knight, archived } = paper;
	const shown = useShown();
	const here = useHere();
	const page = useSelector((now) =>
		now.connection === "open" ? now.page : undefined,
	);
	const from = shown && here && knight !== null && !archived ? page : undefined;

	// Words that arrive, such as a suggestion that was taken, are not typing.
	const words = JSON.stringify([title, body]);
	const typed = useRef({ words, at: 0 });
	/** Something was typed that the knight was not shown yet. */
	const fresh = useRef(false);
	if (typed.current.words !== words) {
		if (state !== "saved") {
			fresh.current = true;
			typed.current.at = Date.now();
		}
		typed.current.words = words;
	}
	/** One word at a time, so the last one stands. */
	const said = useRef<Promise<unknown>>(Promise.resolve());
	const say = useRef((_open: boolean, _page: string) => {});
	say.current = (open, page) => {
		if (open && state === "saved") fresh.current = false;
		said.current = said.current.then(() =>
			book.server
				.ask(`pocket/${id}/look`, {
					method: "POST",
					body: { version, open, page },
				})
				// One that fails is made up for by the next.
				.catch(() => {
					fresh.current ||= open;
				}),
		);
	};

	useEffect(() => {
		if (!from) return;
		say.current(true, from);
		return () => {
			// A connection that is gone took what it had open with it.
			const { connection, page } = store.getState();
			if (connection === "open" && page === from) say.current(false, from);
		};
	}, [from]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: other words begin the rest anew
	useEffect(() => {
		if (!from || state !== "saved" || !fresh.current) return;
		const rest = setTimeout(
			() => say.current(true, from),
			Math.max(0, typed.current.at + REST_MS - Date.now()),
		);
		return () => clearTimeout(rest);
	}, [from, state, words]);
}
