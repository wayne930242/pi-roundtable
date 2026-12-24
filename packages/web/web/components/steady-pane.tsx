import {
	createContext,
	type ReactNode,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useBackSwipe } from "../lib/back-swipe.ts";
import { LiveContext, useLive } from "../lib/live.ts";
import { PaneContext, paneSwitch } from "../lib/pane.ts";

/** What a page needs of the shell that slides it: whether a finger can take it back, and to whom it reports. */
export interface Slide {
	enabled: boolean;
	take(): void;
	drop(page: HTMLElement, dx: number, back: boolean): void;
}
export const SlideContext = createContext<Slide>({
	enabled: false,
	take: () => undefined,
	drop: () => undefined,
});

/**
 * One kept page of the steady shell. In view it draws as any page; out of view it keeps its nodes,
 * its scroll position and its drafts, is inert, and draws nothing its shell hands it until it comes
 * back, but for what it hears itself (a message for its room, the loss of it).
 */
export function SteadyPane(props: {
	id: string;
	/** Where it stands on a wide screen: in the column, beside it, over both, or at the side of such a one. */
	place: "column" | "main" | "full" | "aside";
	/** On a phone a detail lies over its root and the bottom bar. */
	detail?: boolean;
	/** A detail that leaves the bar in view, for another place can be pressed from it. */
	bar?: boolean;
	shown: boolean;
	/**
	 * Out of view it still takes what its shell draws: its parent, and not the page, is told when
	 * something in it may no longer be read, and that must not wait until the page is seen again.
	 */
	follows?: boolean;
	children: ReactNode;
}) {
	const { shown } = props;
	const [pane] = useState(() => paneSwitch(shown));
	useLayoutEffect(() => {
		if (!shown) return;
		pane.show(true);
		return () => pane.show(false);
	}, [pane, shown]);
	const live = useLive();
	const slide = useContext(SlideContext);
	const swipe = useBackSwipe({
		enabled: slide.enabled && shown && props.detail === true,
		take: slide.take,
		drop: slide.drop,
	});
	const held = useRef({ live, children: props.children });
	if (shown || props.follows) held.current = { live, children: props.children };
	return (
		<div
			className="steady-pane"
			data-pane={props.id}
			data-place={props.place}
			data-detail={props.detail || undefined}
			data-bar={props.bar || undefined}
			data-shown={shown || undefined}
			inert={!shown}
			{...swipe}
		>
			<PaneContext.Provider value={pane}>
				<LiveContext.Provider value={held.current.live}>
					{held.current.children}
				</LiveContext.Provider>
			</PaneContext.Provider>
		</div>
	);
}
