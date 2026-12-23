import {
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { translate as t } from "../lib/messages.ts";
import type { Shown } from "../lib/note-desk.ts";
import { useStickToEnd } from "../lib/stick-to-end.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { Icon } from "./icons.tsx";
import { ReadingPosition } from "./reading-position.tsx";
import { type Turn, Turns } from "./turns.tsx";

/** How near its start a conversation is when it reads on by itself. */
const NEAR_START = 400;
/** How close to the end still counts as resting at it. */
const AT_END = 2;

interface Place {
	id: string;
	offset: number;
}

/** The first row in view, and how far it stands from the top of the view. */
function placeIn(box: HTMLElement): Place | undefined {
	const top = box.getBoundingClientRect().top;
	for (const row of box.querySelectorAll<HTMLElement>("[data-mid]")) {
		const rect = row.getBoundingClientRect();
		if (rect.bottom > top && row.dataset.mid)
			return { id: row.dataset.mid, offset: rect.top - top };
	}
}

/** How far the view has to move to have the row back where it was. */
function driftOf(box: HTMLElement, place: Place): number | undefined {
	const row = [...box.querySelectorAll<HTMLElement>("[data-mid]")].find(
		(one) => one.dataset.mid === place.id,
	);
	return (
		row &&
		row.getBoundingClientRect().top -
			box.getBoundingClientRect().top -
			place.offset
	);
}

/**
 * The messages of a conversation opened from the task column. It opens at its end or where it was
 * left, keeps the end in view for a person who is at it, and reads older messages in above without
 * moving what is read. Keyed by its conversation.
 */
export function Talk(props: {
	/** Names the conversation, for the place it was left at. */
	place: string;
	/** None until the first read; nothing is said about the conversation before that. */
	turns: readonly Turn[] | undefined;
	/** The cards among them of what knights did with the notes. */
	notes?: Shown | undefined;
	earlier: boolean;
	older(): Promise<void>;
	/** What stands above the first message of all. */
	origin?: ReactNode;
	/** What stands after the last message. */
	children?: ReactNode;
}) {
	const { place, turns, earlier } = props;
	const places = useWorkVisit()?.memory.board.places;
	const scroller = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const { away, onScroll, onGrow, toEnd, adjust, restore } =
		useStickToEnd(scroller);
	const ready = turns !== undefined;

	useLayoutEffect(() => {
		const box = scroller.current;
		if (!ready || !box) return;
		const left = places?.get(place);
		const drift = left && driftOf(box, left);
		if (drift === undefined) toEnd(false);
		else restore(box.scrollTop + drift);
		return () => {
			const now =
				box.scrollHeight - box.clientHeight - box.scrollTop > AT_END
					? placeIn(box)
					: undefined;
			if (now) places?.set(place, now);
			else places?.delete(place);
		};
	}, [ready, place, places, toEnd, restore]);

	const first = turns?.[0]?.id;
	const held = useRef<Place>(undefined);
	const shown = useRef(first);
	useLayoutEffect(() => {
		const box = scroller.current;
		const drift =
			box && held.current && shown.current !== undefined
				? driftOf(box, held.current)
				: undefined;
		if (shown.current !== first && drift) adjust(drift);
		shown.current = first;
	}, [first, adjust]);

	// Whatever grows the list, or takes from its height, keeps the end in view for a person at it.
	useEffect(() => {
		if (typeof ResizeObserver === "undefined") return;
		const watcher = new ResizeObserver(onGrow);
		if (content.current) watcher.observe(content.current);
		if (scroller.current) watcher.observe(scroller.current);
		return () => watcher.disconnect();
	}, [onGrow]);

	const [reading, setReading] = useState(false);
	const busy = useRef(false);
	const { older } = props;
	const more = useCallback(async () => {
		const box = scroller.current;
		if (busy.current || !box) return;
		busy.current = true;
		held.current = placeIn(box);
		setReading(true);
		await older();
		busy.current = false;
		setReading(false);
	}, [older]);

	return (
		<div className="talk">
			<div
				ref={scroller}
				className="room-scroll"
				onScroll={(event) => {
					onScroll();
					const box = event.currentTarget;
					if (busy.current) held.current = placeIn(box);
					else if (earlier && box.scrollTop < NEAR_START) void more();
				}}
			>
				<div ref={content} className="room-content turns">
					{!ready && (
						<p className="talk-wait" role="status">
							{t("Loading…")}
						</p>
					)}
					{earlier && (
						<button
							type="button"
							className="link-button older"
							disabled={reading}
							onClick={() => void more()}
						>
							{reading ? t("Loading…") : t("Load earlier messages")}
						</button>
					)}
					{turns && !earlier && props.origin}
					{turns && (
						<ReadingPosition
							scroller={scroller}
							notes={props.notes}
							away={away}
							adjust={adjust}
						>
							<Turns turns={turns} />
						</ReadingPosition>
					)}
					{props.children}
				</div>
			</div>
			{away && (
				<button type="button" className="to-end" onClick={() => toEnd(true)}>
					<Icon name="send" size={16} style={{ transform: "rotate(180deg)" }} />
					{t("Latest")}
				</button>
			)}
		</div>
	);
}
