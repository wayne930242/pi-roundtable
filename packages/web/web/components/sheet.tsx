import {
	type ReactNode,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useRef,
} from "react";
import { translate as t } from "../lib/messages.ts";
import { reducedMotion } from "../lib/motion.ts";
import { usePane } from "../lib/visibility.ts";
import { Icon } from "./icons.tsx";

/** How far a drag must go, or how fast it must be, to dismiss the sheet. */
const DISMISS_DISTANCE = 96;
const DISMISS_VELOCITY = 0.6;
const CLOSE_MS = 220;

const compact = () =>
	typeof matchMedia === "function" && matchMedia("(max-width: 719px)").matches;

/** The least room between a hanging menu and the window's edge. */
const EDGE = 8;

/** Says where the sheet's button stands; the style sheet hangs it there on a wide screen alone. */
function hang(dialog: HTMLElement, button: HTMLElement | null | undefined) {
	const box = button?.getBoundingClientRect();
	delete dialog.dataset.hangs;
	if (!box?.width) return;
	dialog.dataset.hangs = "";
	const end = Math.max(EDGE, window.innerWidth - box.right);
	dialog.style.setProperty("--hang-top", `${box.bottom + EDGE}px`);
	dialog.style.setProperty("--hang-end", `${end}px`);
}

/**
 * A modal that rises from the bottom edge on a phone, where it can be dragged down to dismiss, and
 * sits in the middle of the screen elsewhere. It is the browser's own `<dialog>`, so focus stays
 * inside it and Escape closes it; the opening and closing are animated on `transform` and `opacity`.
 * A sheet of a kept page closes as that page goes out of view, where it would hold the whole window;
 * one that holds words is only put away until the page is back.
 */
export function Sheet(props: {
	open: boolean;
	title: string;
	ariaLabel?: string;
	/** A rich heading, in addition to the dialog's accessible title. */
	heading?: ReactNode;
	/** Keep the usual close icon even with a rich heading. */
	iconClose?: boolean;
	/** History-backed sheets give up their own step before another tap can replace them. */
	immediate?: boolean;
	/**
	 * What the person typed or chose in it would be lost with it. It is put away with its page and shown
	 * again with it, and `onClose` tells of the person's own dismissal alone.
	 */
	holdsWords?: boolean | undefined;
	/** The person dismissed it, or the page of a sheet that holds no words went out of view. */
	onClose(): void;
	children: ReactNode;
	/** `palette` is a wide, top-aligned panel for the room switcher; `features` is a popover beside the chat home's grid button on a wide screen. */
	variant?: "sheet" | "palette" | "features";
	/** `wide` is a reading width, for a document; `full` fills the window, for writing at length. */
	size?: "default" | "wide" | "full";
	/** The button a menu hangs from: under it on a wide screen, where the button can be seen. */
	anchor?(): HTMLElement | null;
	/** Where focus goes once the sheet is gone, when the browser's own return would land on nothing. */
	restoreFocus?(): HTMLElement | null;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	const drag = useRef<{ y: number; at: number; dy: number } | undefined>(
		undefined,
	);
	const { open, holdsWords, onClose } = props;
	const labelClose = props.heading && !props.iconClose;
	const pane = usePane();
	const restoreFocus = useRef(props.restoreFocus);
	restoreFocus.current = props.restoreFocus;
	const anchor = useRef(props.anchor);
	anchor.current = props.anchor;
	const closing = useRef(false);
	/** The parent closed it already, so its closing reports nothing back. */
	const quiet = useRef(false);
	const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
	/** How often this component closed the dialog itself: the browser's `close` event, which comes later, is no news then. */
	const own = useRef(0);

	const shut = useCallback(() => {
		const dialog = ref.current;
		if (!dialog?.open) return;
		own.current += 1;
		dialog.close();
	}, []);

	const finish = useCallback(() => {
		clearTimeout(leaving.current);
		shut();
		restoreFocus.current?.()?.focus();
		closing.current = false;
		if (quiet.current) quiet.current = false;
		else onClose();
	}, [shut, onClose]);

	/** Animates out, then closes. */
	const dismiss = useCallback(() => {
		const dialog = ref.current;
		if (!dialog || closing.current) return;
		closing.current = true;
		if (props.immediate || reducedMotion()) {
			finish();
			return;
		}
		dialog.dataset.state = "closing";
		dialog.style.removeProperty("transform");
		leaving.current = setTimeout(finish, CLOSE_MS);
	}, [finish, props.immediate]);

	useEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		const show = () => {
			if (dialog.open || pane?.shown === false) return;
			hang(dialog, anchor.current?.());
			dialog.dataset.state = "opening";
			dialog.showModal();
			// The next frame lets the opening state paint, so the change to `open` animates.
			requestAnimationFrame(() =>
				requestAnimationFrame(() => {
					dialog.dataset.state = "open";
				}),
			);
		};
		if (open) {
			// Opened again while it still slides away: it stays.
			if (quiet.current) {
				clearTimeout(leaving.current);
				quiet.current = false;
				closing.current = false;
				dialog.dataset.state = "open";
			}
			show();
		} else if (dialog.open) {
			// Closed from outside, for instance after Confirm: it still slides away rather than vanishing.
			quiet.current = true;
			dismiss();
		}
		// An owner that keeps it open, as while it saves, has it back with the page.
		return pane?.subscribe(() => {
			if (pane.shown) {
				if (open) show();
			} else if (holdsWords && !closing.current) shut();
			else if (dialog.open) finish();
		});
	}, [open, holdsWords, dismiss, finish, shut, pane]);

	const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
		if (!compact()) return;
		// A button in the header is pressed, not dragged.
		if (event.target instanceof Element && event.target.closest("button, a"))
			return;
		drag.current = { y: event.clientY, at: event.timeStamp, dy: 0 };
		event.currentTarget.setPointerCapture(event.pointerId);
		const dialog = ref.current;
		if (dialog) dialog.dataset.dragging = "true";
	};
	const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
		const current = drag.current;
		const dialog = ref.current;
		if (!current || !dialog) return;
		const dy = Math.max(0, event.clientY - current.y);
		current.dy = dy;
		dialog.style.transform = `translate3d(0, ${dy}px, 0)`;
		dialog.style.setProperty(
			"--sheet-progress",
			String(1 - Math.min(1, dy / 400)),
		);
	};
	const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
		const current = drag.current;
		const dialog = ref.current;
		drag.current = undefined;
		if (!current || !dialog) return;
		delete dialog.dataset.dragging;
		const velocity = current.dy / Math.max(1, event.timeStamp - current.at);
		if (current.dy > DISMISS_DISTANCE || velocity > DISMISS_VELOCITY) {
			dismiss();
			return;
		}
		dialog.style.removeProperty("transform");
		dialog.style.removeProperty("--sheet-progress");
	};

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop is a pointer shortcut; Escape closes the dialog through onCancel
		<dialog
			ref={ref}
			className={
				props.variant === "palette"
					? "sheet palette"
					: props.variant === "features"
						? "sheet features"
						: props.size === "wide"
							? "sheet wide"
							: props.size === "full"
								? "sheet full"
								: "sheet"
			}
			aria-label={props.ariaLabel ?? props.title}
			// `cancel` and `close` rise through the React tree: a sheet inside a sheet must not close its parent.
			onCancel={(event) => {
				if (event.target !== event.currentTarget) return;
				event.preventDefault();
				dismiss();
			}}
			onClick={(event) => {
				if (event.target === event.currentTarget) dismiss();
			}}
			onClose={(event) => {
				if (event.target !== event.currentTarget) return;
				if (own.current) own.current -= 1;
				else if (!closing.current) onClose();
			}}
		>
			<div
				className="sheet-grab"
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={onPointerUp}
			>
				<span className="sheet-handle" />
			</div>
			{props.variant === "palette" ? null : (
				<div
					className="sheet-head"
					onPointerDown={onPointerDown}
					onPointerMove={onPointerMove}
					onPointerUp={onPointerUp}
					onPointerCancel={onPointerUp}
				>
					<h2 title={props.title}>{props.heading ?? props.title}</h2>
					<button
						type="button"
						className={labelClose ? "sheet-close" : "icon-button"}
						aria-label={t("Close")}
						onClick={dismiss}
					>
						<Icon name="close" />
						{labelClose ? t("Close") : null}
					</button>
				</div>
			)}
			<div className="sheet-body">{open ? props.children : null}</div>
		</dialog>
	);
}
