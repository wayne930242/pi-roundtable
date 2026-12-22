import {
	createContext,
	useContext,
	useEffect,
	useRef,
	useSyncExternalStore,
} from "react";
import { signal } from "./signal.ts";
import { useConnection } from "./socket.ts";

/**
 * A page of the steady shell stays mounted while another one shows. Its pane says which of the two
 * it is, as a signal and not a prop: a page that comes back into view must not draw itself again.
 */
export interface Pane {
	/** The page is in view. Out of view it is inert, holds no room's focus and reads nothing. */
	readonly shown: boolean;
	subscribe(listener: () => void): () => void;
}

/** Shows and hides a pane, for the shell that owns it. */
export interface PaneSwitch extends Pane {
	show(next: boolean): void;
}

export function paneSwitch(shown: boolean): PaneSwitch {
	const changed = signal();
	return {
		get shown() {
			return shown;
		},
		subscribe: changed.subscribe,
		show(next) {
			if (shown === next) return;
			shown = next;
			changed.emit();
		},
	};
}

export const PaneContext = createContext<Pane | undefined>(undefined);

/** The pane a page stands in; none in a shell that mounts one page at a time. */
export const usePane = (): Pane | undefined => useContext(PaneContext);

/**
 * Runs `enter` when the page comes into view, and what it returned when it leaves. A page without a
 * pane is in view for as long as it is mounted.
 */
export function useInView(
	enter: () => undefined | (() => void),
	subject: string,
): void {
	const pane = usePane();
	const latest = useRef(enter);
	latest.current = enter;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `subject` names what is in view, which starts over with another one
	useEffect(() => {
		let leave: (() => void) | undefined;
		const follow = () => {
			if (pane?.shown ?? true) leave ??= latest.current() ?? (() => {});
			else {
				leave?.();
				leave = undefined;
			}
		};
		follow();
		const stop = pane?.subscribe(follow);
		return () => {
			stop?.();
			leave?.();
		};
	}, [pane, subject]);
}

const always = () => () => undefined;

/** Whether the page is in view, for the little that must not outlive the visit; it draws again as that changes. */
export function useShown(): boolean {
	const pane = usePane();
	return useSyncExternalStore(
		pane?.subscribe ?? always,
		() => pane?.shown ?? true,
	);
}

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
