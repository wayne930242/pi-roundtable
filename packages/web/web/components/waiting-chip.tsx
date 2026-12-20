import { type RefObject, useEffect, useState } from "react";
import { useWaiting } from "../lib/approvals.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { plural } from "../lib/messages.ts";
import {
	cardSlot,
	openWaiting,
	showCard,
	targetShown,
	useTarget,
} from "../lib/waiting.ts";
import { Icon } from "./icons.tsx";

/** How long after a jump a log drawn anew shows the card again. */
const SETTLE_MS = 1500;

const WAITING_CSS = `
.waiting-chip-slot {
	position: relative;
	z-index: 3;
	height: 0;
}

.waiting-chip {
	position: absolute;
	top: var(--space-2);
	left: 0;
	right: 0;
	margin: 0 auto;
	width: fit-content;
	max-width: calc(100% - 2 * var(--space-2));
	overflow-wrap: anywhere;
	min-height: 2.25rem;
	padding: 0 var(--space-3);
	border-radius: var(--radius-full);
	border-color: transparent;
	background: var(--warn);
	color: var(--bg);
	box-shadow: var(--shadow-2);
	animation: toast-in var(--dur-slow) var(--ease-spring) both;
}

.waiting-chip:hover:not(:disabled) {
	background: var(--warn);
}

.slot[data-lit] > .prompt {
	outline: 3px solid var(--warn);
	outline-offset: 3px;
	transition: outline-color var(--dur-slow) var(--ease-out);
}
`;

/**
 * The room's part of the waiting cards: a chip over the messages while one of its waiting cards is
 * out of view, which brings it back, and the card a jump from elsewhere asked for, shown once the
 * room's history is in. A lazy chunk, mounted only while the room has a card waiting.
 */
export default function WaitingChip(props: {
	roomKey: string;
	scroller: RefObject<HTMLDivElement | null>;
	loaded: boolean;
}) {
	installStyle("waiting", WAITING_CSS);
	const { roomKey, scroller, loaded } = props;
	const scope = { room: roomKey };
	const rows = useWaiting(scope);
	const ids = JSON.stringify(rows.map((row) => `${row.kind}:${row.id}`));
	const target = useTarget();
	const jumping = rows.some(
		(row) => row.kind === "native" && row.id === target,
	);
	const [visible, setVisible] = useState<ReadonlySet<string>>(new Set());

	// Which of the room's waiting cards the scroller does not show. The log draws its slots anew
	// when its full version replaces the first one: each card is watched on the slot that stands
	// now, and what a slot taken out of the page reports no longer counts.
	useEffect(() => {
		const root = scroller.current;
		setVisible(new Set());
		if (!root || !loaded || typeof IntersectionObserver === "undefined") return;
		const wanted = new Set<string>(JSON.parse(ids));
		const inView = new Set<string>();
		const watched = new Map<string, Element>();
		const key = (slot: HTMLElement) =>
			slot.dataset.approval
				? `approval:${slot.dataset.approval}`
				: `native:${slot.dataset.card}`;
		const watch = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const id = key(entry.target as HTMLElement);
					if (watched.get(id) !== entry.target) continue;
					if (entry.isIntersecting && entry.intersectionRatio !== 0)
						inView.add(id);
					else inView.delete(id);
				}
				setVisible(new Set(inView));
			},
			{ root },
		);
		const attach = () => {
			// One pass over the log's slots per batch of changes, however many cards wait.
			const slots = new Map<string, HTMLElement>();
			for (const slot of root.querySelectorAll<HTMLElement>(
				"[data-card], [data-approval]",
			))
				slots.set(key(slot), slot);
			for (const id of wanted) {
				const slot = slots.get(id);
				const old = watched.get(id);
				if (slot === old) continue;
				if (old) {
					watch.unobserve(old);
					watched.delete(id);
					if (inView.delete(id)) setVisible(new Set(inView));
				}
				if (slot) {
					watched.set(id, slot);
					watch.observe(slot);
				}
			}
		};
		attach();
		const redrawn =
			typeof MutationObserver === "undefined"
				? undefined
				: new MutationObserver(attach);
		redrawn?.observe(root, { childList: true, subtree: true });
		return () => {
			watch.disconnect();
			redrawn?.disconnect();
		};
	}, [ids, scroller, loaded]);

	// A jump to one of this room's cards: shown after the room's own first move to its end, and
	// shown again if the log is drawn anew meanwhile (its full version loads after the first paint).
	useEffect(() => {
		const root = scroller.current;
		if (!root || !loaded || !target || !jumping) return;
		let shown: HTMLElement | undefined;
		const show = () => {
			const slot = cardSlot(root, target);
			if (!slot || slot === shown) return;
			shown = slot;
			showCard(root, target);
		};
		const frame = requestAnimationFrame(show);
		const redrawn =
			typeof MutationObserver === "undefined"
				? undefined
				: new MutationObserver(show);
		redrawn?.observe(root, { childList: true, subtree: true });
		const done = setTimeout(() => targetShown(target), SETTLE_MS);
		return () => {
			cancelAnimationFrame(frame);
			redrawn?.disconnect();
			clearTimeout(done);
		};
	}, [loaded, target, jumping, scroller]);

	const count = rows.length;
	const hidden = rows.some((row) => !visible.has(`${row.kind}:${row.id}`));
	return (
		<div className="waiting-chip-slot">
			{hidden ? (
				<button
					type="button"
					className="waiting-chip"
					onClick={() => openWaiting(rows, scope, scroller.current)}
				>
					<Icon name="shield" size={16} />
					{plural(
						count,
						"{count} card waiting for an answer",
						"{count} cards waiting for an answer",
					)}
				</button>
			) : null}
		</div>
	);
}
