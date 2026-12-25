import type { ServerFrame } from "../../src/api-types.ts";
import { store } from "../lib/app-store.ts";
import { frameListeners } from "../lib/frame-taps.ts";
import { forgetNotes, onLogout, onMark, SPACES } from "../lib/pocket-device.ts";
import { SpacesBook } from "./book.ts";
import { dropQuestion, mayLeave } from "./leave.ts";

export interface KeptBook {
	book: SpacesBook;
	stop(): void;
}

/** Opens the Spaces of a login, told what changed elsewhere for as long as its shell stands. */
export function keepSpaces(owner: string): KeptBook {
	const book = new SpacesBook({ owner });
	const onFrame = (frame: ServerFrame) => {
		if (frame.type !== "spaces") return;
		if (frame.ids.length) book.changed(frame.ids);
		if (frame.talk) book.talks.changed(frame.talk);
	};
	let { connects } = store.getState();
	book.talks.away = store.getState().connection !== "open";
	const onStore = () => {
		const { connects: now, connection } = store.getState();
		book.talks.away = connection !== "open";
		if (now === connects) return;
		connects = now;
		book.again();
	};
	// Only another page of this browser tells so.
	const onStorage = ({ key, newValue }: StorageEvent) => {
		if (newValue === null || key?.startsWith(SPACES)) book.follow();
	};
	const onOnline = () => book.again();
	// A phone takes the socket away while the page is out of sight, and the day may be another one.
	const onVisible = () => {
		if (document.visibilityState === "visible") book.again();
	};
	frameListeners.add(onFrame);
	const off = store.subscribe(onStore);
	const unmark = onMark((marked) => {
		if (marked === owner) book.device.renew();
	});
	window.addEventListener("storage", onStorage);
	window.addEventListener("online", onOnline);
	document.addEventListener("visibilitychange", onVisible);
	const stay = onLogout(() => mayLeave(book));
	void book.load();
	// Whether there is a Builder for him, and what it was doing when he left.
	book.talks.of(null);
	return {
		book,
		stop() {
			stay();
			dropQuestion();
			frameListeners.delete(onFrame);
			off();
			unmark();
			window.removeEventListener("storage", onStorage);
			window.removeEventListener("online", onOnline);
			document.removeEventListener("visibilitychange", onVisible);
			book.close();
			// The login ended, or is another person's: what was typed here since goes too.
			const { forbidden, principal } = store.getState();
			if (forbidden) forgetNotes();
			else if (principal) forgetNotes(principal.id);
		},
	};
}
