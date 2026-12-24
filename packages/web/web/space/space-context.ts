import { createContext, useContext, useSyncExternalStore } from "react";
import type { Correction } from "./correction.ts";
import type { OpenSpace } from "./open-space.ts";
import type { Words } from "./words.ts";

export const OpenSpaceContext = createContext<OpenSpace | undefined>(undefined);

/** The Space a part stands in, drawn again with every change of it. */
export function useSpace(): OpenSpace {
	const space = useContext(OpenSpaceContext);
	if (!space) throw new Error("no Space around this part");
	return useFollow(space);
}

/** Draws again whenever this changes. */
export function useFollow<T extends OpenSpace | Words | Correction>(
	what: T,
): T {
	useSyncExternalStore(
		what.subscribe,
		() => what.revision,
		() => 0,
	);
	return what;
}
