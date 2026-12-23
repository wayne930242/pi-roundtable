import {
	createElement,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
import { isStartOver } from "../../src/api-types.ts";
import type { PrimaryItem } from "./approval-timeline.ts";
import { dayKey } from "./format.ts";
import type { Shown } from "./note-desk.ts";
import { useInView } from "./pane.ts";
import type { NoteSet } from "./pocket-acts.ts";
import { PocketContext } from "./pocket-live.ts";
import type { RoomState } from "./rooms.ts";

// The way from a conversation to the cards of the notes in it. Without a notebook nothing of them
// is loaded or asked for.

const load = () =>
	Promise.all([
		import("./note-desk.ts"),
		import("./pocket-acts.ts"),
		import("../components/note-turn.tsx"),
	]).then(([desk, acts, turn]) => ({ ...desk, ...acts, ...turn }));
let ready: Awaited<ReturnType<typeof load>> | undefined;

export interface Notes {
	shown: Shown;
	/** The conversation with the cards in their places. */
	among(items: PrimaryItem[]): PrimaryItem[];
	draw(turn: NoteSet): ReactNode;
}

const never = () => () => undefined;

/** What knights did with the notes of this login in a room, once its messages are here. */
export function useNotes(
	key: string,
	room: Pick<RoomState, "messages" | "more" | "typing"> | undefined,
	loaded: boolean,
	timeZone: string,
): Notes | undefined {
	const book = useContext(PocketContext);
	const [kit, setKit] = useState(ready);
	const wanted = book !== undefined && !kit;
	useEffect(() => {
		if (!wanted) return;
		let here = true;
		load().then(
			(all) => {
				ready = all;
				if (here) setKit(all);
			},
			// The next conversation that is opened asks again.
			() => undefined,
		);
		return () => {
			here = false;
		};
	}, [wanted]);
	const desk = useMemo(
		() => (kit && book ? new kit.NoteDesk(book, key) : undefined),
		[kit, book, key],
	);
	useEffect(() => desk?.open(), [desk]);
	useSyncExternalStore(
		desk?.subscribe ?? never,
		() => desk?.revision ?? 0,
		() => 0,
	);
	const first = room?.messages[0];
	const floor = !loaded
		? undefined
		: first && (room?.more || isStartOver(first))
			? Date.parse(first.at)
			: Number.NEGATIVE_INFINITY;
	useEffect(() => {
		if (floor !== undefined) desk?.reach(floor);
	}, [desk, floor]);
	const shown =
		kit && desk && loaded
			? desk.show(kit.talkOf(room), dayKey(new Date().toISOString(), timeZone))
			: undefined;
	useEffect(() => desk?.fetch());
	useInView(
		() => {
			desk?.returned();
			return undefined;
		},
		`${key} ${desk ? 1 : 0}`,
	);
	return useMemo(
		() =>
			kit && desk && shown
				? {
						shown,
						among: (items) => kit.withNotes(items, shown.turns),
						draw: (turn) =>
							createElement(kit.NoteTurn, { desk, turn, shown, key: turn.key }),
					}
				: undefined,
		[kit, desk, shown],
	);
}
