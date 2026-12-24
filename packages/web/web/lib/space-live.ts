import {
	createContext,
	useContext,
	useEffect,
	useLayoutEffect,
	useState,
	useSyncExternalStore,
} from "react";
import type { SpacesBook } from "../space/book.ts";
import { warmPage } from "./warm-page.ts";

// The Spaces of the login a page is open for. All that draws them, json-render with it, is one chunk
// that a host without them never asks for; this file is what the shell itself needs.

const load = () => import("../pages/space.tsx");
export const ShelfPage = warmPage(() =>
	load().then((m) => ({ default: m.SpaceShelf })),
);
export const SpacePage = warmPage(() =>
	load().then((m) => ({ default: m.SpaceView })),
);

/** Asks before a logout; there is nothing to ask before the Spaces are loaded. */
export const SpaceLeave = warmPage(() =>
	load().then((m) => ({ default: m.SpaceLeave })),
);

export const SpacesContext = createContext<SpacesBook | undefined>(undefined);

const never = () => () => undefined;
/** The Spaces, drawn again with every change of the shelf; none until they are loaded. */
export function useSpaces(): SpacesBook | undefined {
	const book = useContext(SpacesContext);
	useSyncExternalStore(
		book?.subscribe ?? never,
		() => book?.revision ?? 0,
		() => 0,
	);
	return book;
}

/** How long the page the person came for has the line to itself. */
const IDLE_MS = 1500;

/** Opens the Spaces for as long as this login's shell stands: at once when he is `here`, else soon. */
export function useSpacesKeeper(
	on: boolean,
	here: boolean,
	owner: string,
): SpacesBook | undefined {
	const [book, setBook] = useState<SpacesBook>();
	const [go, setGo] = useState(here);
	if (here && !go) setGo(true);
	useEffect(() => {
		if (!on || go) return;
		const idle = setTimeout(() => setGo(true), IDLE_MS);
		return () => clearTimeout(idle);
	}, [on, go]);
	useLayoutEffect(() => {
		if (!on || !go) return;
		let stop: (() => void) | undefined;
		let over = false;
		// A chunk that does not come is told by the page itself, once it is opened.
		load().then(
			(module) => {
				if (over) return;
				ShelfPage.warm();
				SpacePage.warm();
				SpaceLeave.warm();
				const kept = module.keepSpaces(owner);
				stop = kept.stop;
				setBook(kept.book);
			},
			() => undefined,
		);
		return () => {
			over = true;
			stop?.();
			setBook(undefined);
		};
	}, [on, go, owner]);
	// The shell reads which Space the place leads to, so a change of the shelf draws it again.
	useSyncExternalStore(
		book?.subscribe ?? never,
		() => book?.revision ?? 0,
		() => 0,
	);
	return book;
}
