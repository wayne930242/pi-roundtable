import {
	lazy,
	type ReactNode,
	type RefObject,
	Suspense,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { TaskStatusCardView } from "../../src/api-types.ts";
import { useSelector } from "../lib/app-store.ts";
import { waitingIndex } from "../lib/approval-index.ts";
import { useConfig } from "../lib/config.ts";
import { hostUi } from "../lib/frame-taps.ts";
import { translate as t } from "../lib/messages.ts";
import { useNotes } from "../lib/note-live.ts";
import { coordinatorHome, listedCoordinator } from "../lib/primary-chat.ts";
import { middleOf, ReaderContext, useReader } from "../lib/reply-jump.ts";
import { timeline } from "../lib/rooms.ts";
import { useStickToEnd } from "../lib/stick-to-end.ts";
import { useVault } from "../lib/vault-live.ts";
import type { EndedUses } from "../lib/vault-places.ts";
import { useShown } from "../lib/visibility.ts";
import { useWorkReading } from "../lib/work-reading.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { ConnectorCard, useConnectorCards } from "./connector-cards.tsx";
import { Icon } from "./icons.tsx";
import { ProgressStrip } from "./progress-strip.tsx";
import { ReadingPosition } from "./reading-position.tsx";
import {
	loadOlderMessages,
	olderPageOf,
	RoomLog,
	useRoomHistory,
} from "./room-log.tsx";
import { Empty, Failure, Loading } from "./states.tsx";

// The read marks and the divider of new messages load beside the log; until they do the log shows as it is.
const ReadLog = lazy(() => hostUi().then((ui) => ({ default: ui.ReadLog })));

// The chip that brings back a waiting card out of view, and a jump's card, load while a card waits here.
const WaitingChip = lazy(() => import("./waiting-chip.tsx"));
const VaultCards = lazy(() => import("./vault-use-card.tsx"));

/**
 * Brings the end back in view when the log takes its stand-in's place. For a moment the scroller
 * holds neither, so the browser moves it to its start, and a log as tall as its stand-in is no
 * growth to follow. A new observer reports once in any case, when the rows have their real height.
 */
function Drawn(props: {
	content: RefObject<HTMLElement | null>;
	then(): void;
}) {
	const { content, then } = props;
	useLayoutEffect(() => {
		if (!content.current || typeof ResizeObserver === "undefined") return;
		const once = new ResizeObserver(() => {
			once.disconnect();
			then();
		});
		once.observe(content.current);
		return () => once.disconnect();
	}, [content, then]);
	return null;
}

/**
 * A room's conversation as a chat: its messages and cards in a list that opens at the end and keeps
 * it in view, earlier messages on request, the running turn's progress, a button back to the newest,
 * and the room's composer under it. The room's page and the table page's chat mode both show it;
 * `composer` draws the box, given the scroll to the end that a send asks for.
 */
export function RoomChat(props: {
	roomKey: string;
	primary?: boolean;
	tasks?: readonly TaskStatusCardView[] | undefined;
	/** Who the progress strip names when no reply of an agent is there yet. */
	name: string;
	composer(toEnd: (smooth: boolean) => void): ReactNode;
}) {
	const { roomKey } = props;
	const room = useSelector((state) => state.rooms[roomKey]);
	const parts = useSelector((state) => ({
		rooms: state.rooms,
		cards: state.cards,
		cardOrder: state.cardOrder,
	}));
	const { loaded, error } = useRoomHistory(roomKey);
	const requests = useConnectorCards(props.primary === true);
	const config = useConfig();
	const primary = props.primary && coordinatorHome(config);
	const approvals = useSelector(
		(state) =>
			primary && listedCoordinator(state) === roomKey
				? state.approvals
				: undefined,
		JSON.stringify([primary, roomKey]),
	);
	const waiting = useSelector(
		(state) => waitingIndex(state, { room: roomKey }).length > 0,
		roomKey,
	);
	const [loadingOlder, setLoadingOlder] = useState(false);
	const scroller = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const { away, onScroll, onGrow, toEnd, adjust, restore } =
		useStickToEnd(scroller);
	// A jump leaves the end the way a person's own scroll does, so nothing that grows pulls it back.
	const reader = useReader({
		older: olderPageOf(roomKey),
		show: (row) => scroller.current && restore(middleOf(scroller.current, row)),
	});
	const main = useSelector(
		(state) => listedCoordinator(state) === roomKey,
		roomKey,
	);
	const vault = useVault();
	const shown = useShown();
	const uses =
		main && primary && shown && vault?.cards.length ? vault : undefined;
	const revision = uses?.revision;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the desk changes its cards in place, and counts it
	const ended = useMemo<EndedUses | undefined>(
		() =>
			uses && {
				cards: uses.cards.filter((card) => !uses.live(card)),
				draw: (card) => (
					<Suspense fallback={null}>
						<VaultCards desk={uses} cards={[card]} />
					</Suspense>
				),
			},
		[uses, revision],
	);
	const notes = useNotes(
		roomKey,
		main,
		room,
		loaded && !error,
		config.timeZone,
	);
	const checking = !!useWorkVisit() && (!loaded || !!error);
	const mountedLast = useRef<number | undefined>(undefined);
	const prepend = useRef<number | undefined>(undefined);

	const items = useMemo(() => timeline(parts, roomKey), [parts, roomKey]);

	// New messages slide in; the ones present when the room opened do not.
	if (loaded && mountedLast.current === undefined)
		mountedLast.current = room?.messages.at(-1)?.id ?? 0;

	// Opening a room lands at its end.
	// biome-ignore lint/correctness/useExhaustiveDependencies: only the first load jumps
	useLayoutEffect(() => {
		if (loaded) toEnd(false);
	}, [loaded]);
	useWorkReading(
		roomKey,
		loaded && !error,
		scroller,
		restore,
		loadOlderMessages,
	);

	// Older messages added above must not move what the person reads.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the first message's id says older ones came
	useLayoutEffect(() => {
		const element = scroller.current;
		if (element && prepend.current !== undefined) {
			element.scrollTop += element.scrollHeight - prepend.current;
			prepend.current = undefined;
		}
	}, [room?.messages[0]?.id]);

	// Whatever grows the list (a message, a stream, an image), or takes from its height (a phone's
	// keyboard, a longer draft), keeps the end in view for a person who is at it.
	useEffect(() => {
		if (typeof ResizeObserver === "undefined") return;
		const watcher = new ResizeObserver(onGrow);
		if (content.current) watcher.observe(content.current);
		if (scroller.current) watcher.observe(scroller.current);
		return () => watcher.disconnect();
	}, [onGrow]);

	const loadOlder = async () => {
		const first = room?.messages[0];
		if (!first || loadingOlder) return;
		setLoadingOlder(true);
		// The primary chat anchors the actual reading row even when a status changes during the fetch.
		if (!props.tasks && !approvals && !notes)
			prepend.current = scroller.current?.scrollHeight;
		const done = await loadOlderMessages(roomKey);
		if (!done) prepend.current = undefined;
		setLoadingOlder(false);
	};

	const log = {
		roomKey,
		tasks: props.tasks,
		approvals,
		notes,
		uses: ended,
		enterAfter: mountedLast.current,
		quotable: !room?.view?.readOnly,
	};
	const lastAgent = [...(room?.messages ?? [])]
		.reverse()
		.find((m) => m.kind === "agent");
	return (
		<>
			{waiting && !checking ? (
				<Suspense fallback={null}>
					<WaitingChip roomKey={roomKey} scroller={scroller} loaded={loaded} />
				</Suspense>
			) : null}
			<div className="room-scroll" ref={scroller} onScroll={onScroll}>
				<div className="room-content" ref={content}>
					{error ? <Failure message={error} /> : null}
					{!loaded && !error ? <Loading /> : null}
					{!checking && room?.more ? (
						<button
							type="button"
							className="secondary older"
							disabled={loadingOlder}
							onClick={loadOlder}
						>
							{loadingOlder ? t("Loading…") : t("Load earlier messages")}
						</button>
					) : null}
					{loaded &&
					items.length === 0 &&
					!props.tasks?.length &&
					!approvals?.inline.size &&
					!notes?.shown.turns.length &&
					!uses &&
					!requests.length ? (
						<Empty>{t("No messages yet. Say hello.")}</Empty>
					) : null}
					{!checking && (
						<ReadingPosition
							scroller={scroller}
							cards={props.tasks}
							approvals={approvals}
							notes={notes?.shown}
							first={room?.messages[0]?.id}
							away={away}
							adjust={adjust}
						>
							<ReaderContext.Provider value={reader}>
								<Suspense fallback={<RoomLog {...log} />}>
									<ReadLog {...log} scroller={scroller} />
									<Drawn content={content} then={onGrow} />
								</Suspense>
							</ReaderContext.Provider>
						</ReadingPosition>
					)}
					{requests.map((card) => (
						<ConnectorCard key={card.id} card={card} />
					))}
					{uses && (
						<Suspense fallback={null}>
							<VaultCards
								desk={uses}
								cards={uses.cards.filter((card) => uses.live(card))}
							/>
						</Suspense>
					)}
					{!checking && room?.typing ? (
						<ProgressStrip
							name={lastAgent?.author ?? props.name}
							progress={room.progress}
						/>
					) : null}
				</div>
			</div>
			{away ? (
				<button type="button" className="to-end" onClick={() => toEnd(true)}>
					<Icon name="send" size={16} style={{ transform: "rotate(180deg)" }} />
					{props.tasks ? t("Jump to latest progress") : t("Latest")}
				</button>
			) : null}
			{!checking && props.composer(toEnd)}
		</>
	);
}
