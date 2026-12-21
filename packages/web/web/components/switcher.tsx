import {
	type KeyboardEvent,
	lazy,
	type PointerEvent,
	type ReactNode,
	type RefObject,
	Suspense,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { chatsHome } from "../lib/home-mode.ts";
import { translate as t } from "../lib/messages.ts";
import { blocksSwipe, overPage, Swipe } from "../lib/swipe.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { DrawerSheets } from "./work-sheet.tsx";

// The rows load apart from the drawer's gesture code: they are only drawn once it opens, and are fetched when it is mounted.
// A host with the chat home gets the home's own layout; the others keep the sections.
const loadList = () =>
	chatsHome() ? import("./switcher-chats.tsx") : import("./switcher-list.tsx");
const List = lazy(loadList);
const loadWork = () => import("../pages/task-board.tsx");
const WorkRail = lazy(loadWork);

type DrawerState = "closed" | "dragging" | "open";

/** The history entry the open drawer stands on, so the system Back closes it before it leaves the room. */
const ENTRY = { rtSwitcher: true };
function leaveDrawer() {
	if (window.history.state?.rtWorkSheet) window.history.go(-2);
	else window.history.back();
}
const onEntry = (): boolean =>
	Boolean(
		(window.history.state as { rtSwitcher?: boolean } | null)?.rtSwitcher,
	);

function clearDrawerStep() {
	const { rtSwitcher, rtDrawer, rtWorkSheet, ...route } = window.history.state;
	window.history.replaceState(Object.keys(route).length ? route : null, "");
}

/** What the drawer needs from `useSwitcher`. */
export interface DrawerProps {
	state: DrawerState;
	drawerId?: string;
	root: RefObject<HTMLDivElement | null>;
	panel: RefObject<HTMLDivElement | null>;
	/** Closes the drawer by stepping back off its history entry, then runs `then`. */
	close(then?: () => void): void;
	/** The swipe that closes an open drawer. */
	handlers: SwipeHandlers;
}

export interface SwipeHandlers {
	onPointerDown(event: PointerEvent<HTMLElement>): void;
	onPointerMove(event: PointerEvent<HTMLElement>): void;
	onPointerUp(event: PointerEvent<HTMLElement>): void;
	onPointerCancel(event: PointerEvent<HTMLElement>): void;
}

/**
 * The room switcher's drawer on a phone: a swipe right that starts anywhere in the left half of
 * the room pulls it open (`surface`, on the room's page), `show` opens it from a button, and a tap,
 * a swipe left, Escape or the system Back closes it. The right edge is left to the system (see `Swipe`).
 */
export function useSwitcher(enabled: boolean): {
	enabled: boolean;
	surface: SwipeHandlers;
	show(): void;
	drawer: DrawerProps;
} {
	const memory = useWorkVisit()?.memory;
	const work = !!memory;
	const [opened, setOpened] = useState<{ id?: string }>();
	const open = !!opened;
	const [dragging, setDragging] = useState(false);
	/** Counts the fingers let go, so the paint is cleared after each, even one whose drag never rendered. */
	const [lifts, setLifts] = useState(0);
	const root = useRef<HTMLDivElement>(null);
	const panel = useRef<HTMLDivElement>(null);
	const swipe = useRef<{ pointer: number; swipe: Swipe } | undefined>(
		undefined,
	);
	const live = useRef(false);
	/** The drawer stands on its own history entry. */
	const pushed = useRef(false);
	// Only the same mounted work surface and owner can restore this drawer on Forward.
	const drawerId = useRef<string | undefined>(undefined);
	const leaving = useRef(false);
	const active = useRef(enabled);
	active.current = enabled;
	const after = useRef<(() => void) | undefined>(undefined);
	const returnTo = useRef<Element | null>(null);

	// Keep the committed open state on cancellation. Clear the painted offset
	// in the same frame as the next state, even if the drag never rendered.
	const release = useCallback(() => {
		swipe.current = undefined;
		if (!live.current) return false;
		live.current = false;
		setDragging(false);
		setLifts((count) => count + 1);
		return true;
	}, []);

	const commitOpen = useCallback(() => {
		if (!pushed.current) {
			drawerId.current = work ? crypto.randomUUID() : undefined;
			window.history.pushState(
				work ? { ...ENTRY, rtDrawer: drawerId.current } : ENTRY,
				"",
				window.location.href,
			);
			pushed.current = true;
		}
		returnTo.current = document.activeElement;
		setOpened({ id: drawerId.current });
	}, [work]);

	const close = useCallback(
		(then?: () => void) => {
			release();
			if (!pushed.current) {
				setOpened(undefined);
				then?.();
				return;
			}
			if (leaving.current) return;
			leaving.current = true;
			after.current = then;
			leaveDrawer();
		},
		[release],
	);

	// The step back off the drawer's entry (the system Back, or `close`) is what closes it.
	useEffect(() => {
		const onPop = () => {
			// A disabled switcher in the rail must not clear its parent's live step.
			if (!pushed.current && !active.current) return;
			if (onEntry()) {
				if (
					drawerId.current &&
					window.history.state.rtDrawer === drawerId.current
				) {
					if (!pushed.current) {
						pushed.current = true;
						commitOpen();
					}
					return;
				}
				if (!work && pushed.current) return;
				// A reload or another owner can leave old drawer steps behind this one.
				clearDrawerStep();
			}
			if (pushed.current) {
				release();
				pushed.current = false;
				leaving.current = false;
				setOpened(undefined);
				const then = after.current;
				after.current = undefined;
				then?.();
			}
		};
		window.addEventListener("popstate", onPop);
		return () => {
			window.removeEventListener("popstate", onPop);
			if (pushed.current && onEntry() && !leaving.current) {
				// Split view or a different owner can replace the whole drawer.
				if (work) {
					leaving.current = true;
					leaveDrawer();
				} else window.history.replaceState(null, "", window.location.href);
			}
		};
	}, [work, release, commitOpen]);

	const previous = useRef(memory);
	useEffect(() => {
		if (previous.current === memory) return;
		previous.current = memory;
		drawerId.current = undefined;
		after.current = undefined;
		if (open) close();
	}, [memory, open, close]);

	useEffect(() => {
		if (!work) return;
		if (enabled) {
			if (!pushed.current && onEntry()) clearDrawerStep();
			return;
		}
		drawerId.current = undefined;
		if (open) close();
		else release();
	}, [work, enabled, open, close, release]);

	// A drawer that is open takes focus, and gives it back when it closes.
	useEffect(() => {
		if (open) panel.current?.focus();
		else if (returnTo.current instanceof HTMLElement) {
			returnTo.current.focus();
			returnTo.current = null;
		}
	}, [open]);

	// The drawer's state after a swipe is drawn in the same frame as the finger's place is let go, so
	// the panel's transition starts from where the finger left it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: `lifts` is the trigger; the effect reads the element
	useLayoutEffect(() => {
		root.current?.style.removeProperty("--switcher-progress");
	}, [lifts]);

	const paint = (progress: number) => {
		root.current?.style.setProperty("--switcher-progress", String(progress));
	};

	const handlers = (from: "closed" | "open"): SwipeHandlers => {
		const finish = (event: PointerEvent<HTMLElement>) => {
			const current = swipe.current;
			if (!current || current.pointer !== event.pointerId) return;
			if (!release()) return;
			const opens = current.swipe.finish(event.timeStamp);
			if (opens === undefined) return;
			if (opens) commitOpen();
			else if (from === "open") {
				// Closed at once, not when Back lands: the panel slides on from where the finger left it.
				setOpened(undefined);
				close();
			}
		};
		return {
			onPointerDown(event) {
				if (event.pointerType !== "touch") return;
				// The room's handlers see the open drawer's touches too, as it sits inside the room.
				if (from === "closed" && (!enabled || open)) return;
				// A second finger ends the swipe.
				if (swipe.current) {
					release();
					return;
				}
				if (from === "closed" && overPage(event.target, event.currentTarget))
					return;
				if (work && window.getSelection()?.isCollapsed === false) return;
				if (blocksSwipe(event.target, event.currentTarget)) return;
				const started = new Swipe(from, window.innerWidth);
				if (started.begin(event.clientX, event.clientY, event.timeStamp))
					swipe.current = { pointer: event.pointerId, swipe: started };
			},
			onPointerMove(event) {
				const current = swipe.current;
				if (!current || current.pointer !== event.pointerId) return;
				const moved = current.swipe.move(
					event.clientX,
					event.clientY,
					event.timeStamp,
				);
				if (moved.state === "reject") {
					swipe.current = undefined;
					return;
				}
				if (moved.state !== "drag") return;
				if (!live.current) {
					live.current = true;
					setDragging(true);
					event.currentTarget.setPointerCapture?.(event.pointerId);
				}
				paint(moved.progress);
			},
			onPointerUp: finish,
			onPointerCancel(event) {
				if (swipe.current?.pointer === event.pointerId) release();
			},
		};
	};

	return {
		enabled,
		surface: handlers("closed"),
		show: () => {
			if (enabled && !open) commitOpen();
		},
		drawer: {
			state: dragging ? "dragging" : open ? "open" : "closed",
			drawerId: opened?.id,
			root,
			panel,
			close,
			handlers: handlers("open"),
		},
	};
}

/** The drawer that lists the rooms: waiting cards first, then by latest activity, with a search field on top. */
export function RoomSwitcher(props: DrawerProps & { current: string }) {
	const { current, close } = props;
	const work = !!useWorkVisit();
	useEffect(() => {
		if (work) void loadWork();
		else void loadList();
	}, [work]);
	return (
		<SwitcherDrawer
			{...props}
			label={work ? t("Task board") : t("Switch rooms")}
		>
			{work ? (
				<WorkRail routeKey={undefined} rail={{ current, close }} />
			) : (
				<List current={current} close={close} />
			)}
		</SwitcherDrawer>
	);
}

export function SwitcherDrawer(
	props: DrawerProps & { label: string; children: ReactNode },
) {
	const { state, close } = props;
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Escape is a keyboard shortcut for the dialog inside; the swipe is a touch gesture with the scrim's tap as the pointer path
		<div
			className="switcher"
			ref={props.root}
			data-state={state}
			inert={state === "closed"}
			onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
				if (event.key === "Escape" && state !== "closed") {
					if (
						event.target instanceof Element &&
						event.target.closest("dialog[open]")
					)
						return;
					event.stopPropagation();
					close();
				}
			}}
			{...props.handlers}
		>
			<div
				className="switcher-scrim"
				aria-hidden="true"
				onClick={() => close()}
			/>
			<div
				className="switcher-panel"
				ref={props.panel}
				role="dialog"
				aria-modal="true"
				aria-label={props.label}
				tabIndex={-1}
			>
				{state === "closed" ? null : (
					<DrawerSheets drawerId={props.drawerId}>
						<Suspense fallback={null}>{props.children}</Suspense>
					</DrawerSheets>
				)}
			</div>
		</div>
	);
}
