import {
	createContext,
	useContext,
	useLayoutEffect,
	useState,
	useSyncExternalStore,
} from "react";
import type { ServerFrame } from "../../src/api-types.ts";
import { store } from "./app-store.ts";
import { frameListeners } from "./frame-taps.ts";
import { PocketBook } from "./pocket-book.ts";
import { forgetNotes, onLogout } from "./pocket-device.ts";
import { dropQuestion, mayLeave } from "./pocket-leave.ts";

// The notebook of the login a page is open for: one book for all that draws it, told what changed
// elsewhere, and sending what waits when the connection or the page comes back.

/** Several changes at once are read together. */
const GATHER_MS = 120;
const AGAIN_MS = 3000;

export const PocketContext = createContext<PocketBook | undefined>(undefined);

/** The notebook, drawn again with every change of it; none where the host has none. */
export function usePocket(): PocketBook | undefined {
	const book = useContext(PocketContext);
	useSyncExternalStore(
		book?.subscribe ?? never,
		() => book?.revision ?? 0,
		() => 0,
	);
	return book;
}
const never = () => () => undefined;

/** Opens the notebook for as long as this login's shell stands. */
export function usePocketKeeper(
	on: boolean,
	owner: string,
): PocketBook | undefined {
	const [book, setBook] = useState<PocketBook>();
	useLayoutEffect(() => {
		if (!on) return;
		const kept = keep(owner);
		setBook(kept.book);
		return () => {
			kept.stop();
			setBook(undefined);
		};
	}, [on, owner]);
	return book;
}

function keep(owner: string) {
	forgetNotes(owner);
	const book = new PocketBook({ owner });
	const changed = new Set<string>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	// One reading at a time: whether a knight reads a note moves without a version, so the last answer counts.
	let reading: Promise<void> = Promise.resolve();
	const soon = (ms: number) => {
		timer ??= setTimeout(() => {
			timer = undefined;
			reading = reading.then(() => {
				const ids = [...changed];
				changed.clear();
				return book.refresh(ids).catch(() => {
					for (const id of ids) changed.add(id);
					soon(AGAIN_MS);
				});
			});
		}, ms);
	};
	const onFrame = (frame: ServerFrame) => {
		if (frame.type !== "pocket") return;
		for (const id of frame.ids) changed.add(id);
		soon(GATHER_MS);
	};
	let { connects } = store.getState();
	// What changed while the socket was away was not told.
	const onStore = () => {
		const now = store.getState().connects;
		if (now === connects) return;
		connects = now;
		book.again();
	};
	const onOnline = () => book.again();
	const onHide = () => {
		book.jot.leave();
		book.flush();
	};
	const onVisible = () => {
		if (document.visibilityState === "hidden") return onHide();
		book.jot.back();
		book.wake();
	};
	frameListeners.add(onFrame);
	const off = store.subscribe(onStore);
	window.addEventListener("online", onOnline);
	window.addEventListener("pagehide", onHide);
	document.addEventListener("visibilitychange", onVisible);
	const stay = onLogout(() => mayLeave(book));
	book.wake();
	return {
		book,
		stop() {
			stay();
			dropQuestion();
			clearTimeout(timer);
			frameListeners.delete(onFrame);
			off();
			window.removeEventListener("online", onOnline);
			window.removeEventListener("pagehide", onHide);
			document.removeEventListener("visibilitychange", onVisible);
			// A step this person still owes can close the notebook while they write.
			book.jot.leave();
			book.close();
			// The login ended, or is another person's: this one's copies go with it.
			const { forbidden, principal } = store.getState();
			if (forbidden) forgetNotes();
			else if (principal) forgetNotes(principal.id);
		},
	};
}
