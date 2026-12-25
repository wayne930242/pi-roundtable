import { useConnection } from "./socket.ts";
import { useInView } from "./visibility.ts";

export * from "./visibility.ts";
/** While the page is in view and `ready`, it is the room whose progress streams here. */
export function useRoomFocus(room: string, ready = true): void {
	const connection = useConnection();
	useInView(() => {
		if (!ready) return undefined;
		connection.focus(room);
		return () => connection.focus(undefined);
	}, `${room} ${ready}`);
}

/** The first element for a selector that the person can reach, not one in a page out of view. */
export const onScreen = (selector: string): HTMLElement | undefined =>
	[...document.querySelectorAll<HTMLElement>(selector)].find(
		(node) => !node.closest("[inert]"),
	);
