import {
	type KeyboardEvent,
	type PointerEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Icon } from "../../components/icons.tsx";
import { EASE_OUT, settleBack, useBackSwipe } from "../../lib/back-swipe.ts";
import { composingKey } from "../../lib/ime.ts";
import { useMedia } from "../../lib/media.ts";
import { translate as t } from "../../lib/messages.ts";
import { reducedMotion } from "../../lib/motion.ts";
import { onScreen, useShown } from "../../lib/pane.ts";
import { hrefFor, navigate } from "../../lib/router.ts";
import { useSpaces } from "../../lib/space-live.ts";
import type { SpacesBook } from "../book.ts";
import { LeftWords } from "../left-strip.tsx";
import { useFollow } from "../space-context.ts";
import { TalkBox } from "./box.tsx";
import { glide } from "./glide.ts";
import { Mark, TalkLog } from "./log.tsx";
import type { Talk } from "./talk.ts";

/** A page of the Spaces with room for the Helper: beside it on a wide screen, over it on a phone. */
export function WithHelper({
	at,
	children,
}: {
	/** The Space shown here, or null for the shelf. */
	at: string | null;
	children: ReactNode;
}) {
	const book = useSpaces();
	return (
		<div className="space-stand">
			{children}
			{book ? <Place book={book} at={at} /> : null}
		</div>
	);
}

function Place({ book, at }: { book: SpacesBook; at: string | null }) {
	const { open } = useFollow(book.talks);
	const wide = useMedia("(min-width: 1024px)");
	const shown = useShown();
	const talk = open?.at === at ? open.talk : undefined;
	// It is drawn until it has moved out.
	const [drawn, setDrawn] = useState(talk);
	if (talk && talk !== drawn) setDrawn(talk);
	// Over a phone's page it would hold the whole window, so it goes with the page it belongs to.
	if (!drawn || (!wide && !shown)) return null;
	return (
		<Panel
			key={`${drawn.key} ${wide}`}
			book={book}
			talk={drawn}
			wide={wide}
			shown={shown}
			leaving={!talk}
			onGone={() => setDrawn(undefined)}
		/>
	);
}

interface PanelProps {
	book: SpacesBook;
	talk: Talk;
	wide: boolean;
	shown: boolean;
	leaving: boolean;
	onGone(): void;
}

function Panel({ book, talk, wide, shown, leaving, onGone }: PanelProps) {
	const { talks } = book;
	useFollow(talk);
	const box = useRef<HTMLElement>(null);
	/** How far a finger has already taken it. */
	const pulled = useRef(0);
	const field = () => box.current?.querySelector("textarea");

	useEffect(
		() =>
			shown && !leaving ? talks.watch(wide ? "beside" : "over") : undefined,
		[talks, shown, wide, leaving],
	);
	const gone = useRef(onGone);
	gone.current = onGone;
	useLayoutEffect(() => {
		const panel = box.current;
		if (!panel) return;
		if (!leaving) {
			// The browser gives the focus to the way back, so no keyboard comes up by itself.
			if (panel instanceof HTMLDialogElement) {
				if (!panel.open) panel.showModal();
			} else if (!writing()) panel.querySelector("textarea")?.focus(QUIET);
			slide(panel, [OUT, "none"], 250);
			return;
		}
		const done = () => {
			if (panel instanceof HTMLDialogElement) panel.close();
			gone.current();
		};
		const from = `translate3d(${pulled.current}px, 0, 0)`;
		pulled.current = 0;
		const moving = slide(panel, [from, OUT], 210);
		if (!moving) return done();
		moving.onfinish = done;
		// Opened again on its way out, it comes back.
		return () => {
			moving.onfinish = null;
			moving.finished.catch(() => undefined);
			moving.cancel();
			panel.style.transform = "";
		};
	}, [leaving]);

	const at = talks.open?.at;
	const draft = at?.startsWith("new:") ? at : undefined;
	const close = () => {
		if (draft) {
			book.focusDraft = draft;
			talks.hide();
			if (window.history.state?.rtShelf === draft && window.history.length > 1)
				window.history.back();
			else navigate("space", undefined, { replace: true });
			return;
		}
		const held = box.current?.contains(document.activeElement);
		if (wide) glide(() => talks.hide());
		else talks.hide();
		if (held && wide) onScreen("[data-helper-door]")?.focus(QUIET);
	};
	const swipe = useBackSwipe({
		enabled: !wide && !leaving,
		take: () => undefined,
		drop(page, dx, back) {
			if (!back) return settleBack(page, dx);
			pulled.current = dx;
			close();
		},
	});
	const name = talks.nameOf(talk);
	const said = talks.open?.talk === talk ? talks.news : "";
	const inside = (
		<>
			<header className="space-helper-head">
				{wide ? null : (
					<button
						type="button"
						className="icon-button"
						aria-label={t("Back")}
						onClick={close}
					>
						<Icon name="back" />
					</button>
				)}
				<Mark size={34} />
				<div className="space-name">
					<h2>{t("Helper")}</h2>
					<p>
						{name === undefined
							? t("Make a new Space")
							: t("Adjust {name}", { name })}
					</p>
				</div>
				{wide ? (
					<button
						type="button"
						className="icon-button"
						aria-label={t("Put the Helper away")}
						onClick={close}
					>
						<Icon name="close" />
					</button>
				) : null}
			</header>
			{draft && talk.state === "gone" ? (
				<div className="space-alone">
					<p role="status">{t("This draft is no longer here.")}</p>
					{talk.held ? (
						<LeftWords text={talk.text} letGo={() => talk.clear()} />
					) : null}
					<a
						href={hrefFor("space")}
						onClick={(event) => {
							if (
								event.button === 0 &&
								!event.altKey &&
								!event.ctrlKey &&
								!event.shiftKey &&
								!event.metaKey
							) {
								event.preventDefault();
								close();
							}
						}}
					>
						{t("Back to all Spaces")}
					</a>
				</div>
			) : (
				<>
					<TalkLog
						book={book}
						talk={talk}
						onWords={() => field()?.focus(QUIET)}
					/>
					<TalkBox talk={talk} onSend={() => void talk.send()} />
				</>
			)}
			<p className="visually-hidden" role="status">
				{said}
			</p>
		</>
	);
	const props = {
		className: "space-helper",
		onKeyDownCapture: heldKey,
		"aria-label": t("Helper"),
		"data-leaving": leaving || undefined,
		inert: leaving,
	};
	if (wide)
		return (
			<aside
				ref={box}
				{...props}
				onKeyDown={(event) => {
					if (event.key === "Escape" && mine(event)) close();
				}}
			>
				{inside}
			</aside>
		);
	return (
		<dialog
			ref={box as RefObject<HTMLDialogElement | null>}
			{...props}
			{...only(swipe)}
			onCancel={(event) => {
				if (event.target !== event.currentTarget) return;
				event.preventDefault();
				close();
			}}
		>
			{inside}
		</dialog>
	);
}

const OUT = "translate3d(100%, 0, 0)";
const QUIET = { preventScroll: true };

/** An Escape of this panel, and not one of an open drawing or of a word being composed. */
const mine = (event: KeyboardEvent<HTMLElement>) =>
	!event.defaultPrevented &&
	!composingKey(event.nativeEvent) &&
	!(event.target as Element).closest("dialog");

/** A key that is held down presses once. The next button would come under it before he saw what it is. */
const heldKey = (event: KeyboardEvent<HTMLElement>) => {
	if (
		event.repeat &&
		(event.key === "Enter" || event.key === " ") &&
		(event.target as Element).closest("button, summary")
	)
		event.preventDefault();
};

/** He is in a field of the page. */
const writing = () =>
	document.activeElement?.matches("input, textarea") &&
	!document.activeElement.closest(".space-helper");

function slide(
	panel: HTMLElement,
	[from, to]: [string, string],
	duration: number,
): Animation | undefined {
	if (reducedMotion() || typeof panel.animate !== "function") return undefined;
	return panel.animate([{ transform: from }, { transform: to }], {
		duration,
		easing: EASE_OUT,
		fill: to === "none" ? "none" : "forwards",
	});
}

/** The page under it has a swipe of its own, which must not hear of the same finger. */
function only<K extends string>(
	handlers: Record<K, (event: PointerEvent<HTMLElement>) => void>,
) {
	const entries = Object.entries(handlers) as [
		K,
		(event: PointerEvent<HTMLElement>) => void,
	][];
	return Object.fromEntries(
		entries.map(([name, handle]) => [
			name,
			(event: PointerEvent<HTMLElement>) => {
				event.stopPropagation();
				handle(event);
			},
		]),
	) as Record<K, (event: PointerEvent<HTMLElement>) => void>;
}
