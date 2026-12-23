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
import type { Turn } from "../components/turns.tsx";
import type { PrimaryItem } from "./approval-timeline.ts";
import { dayKey } from "./format.ts";
import type { Said, Shown } from "./note-desk.ts";
import type { TaskRead } from "./note-ends.ts";
import { useInView } from "./pane.ts";
import type { NoteSet, TaskSaid } from "./pocket-acts.ts";
import { PocketContext } from "./pocket-live.ts";
import type { RoomState } from "./rooms.ts";
import type { TaskMessage } from "./task-workspace.ts";

// The way from a conversation to the cards of the notes in it. Without a notebook nothing of them
// is loaded or asked for.

const load = () =>
	Promise.all([
		import("./note-desk.ts"),
		import("./pocket-acts.ts"),
		import("../components/note-turn.tsx"),
	]).then(([desk, acts, turn]) => ({ ...desk, ...acts, ...turn }));
let ready: Awaited<ReturnType<typeof load>> | undefined;

interface Drawn {
	kit: NonNullable<typeof ready>;
	shown: Shown;
	draw(turn: NoteSet): ReactNode;
}
export interface Notes extends Omit<Drawn, "kit"> {
	/** The conversation with the cards in their places. */
	among(items: PrimaryItem[]): PrimaryItem[];
}
export interface TaskNotes extends Pick<Drawn, "shown"> {
	/** The messages of a task's conversation with the cards in their places. */
	among(turns: Turn[]): Turn[];
}

const never = () => () => undefined;
const nothing = () => undefined;

/** The place that stands for the acts without one (`actsQuery`). */
const ELSEWHERE = "main";
const NONE: readonly never[] = [];

/**
 * What knights did with the notes of this login in a room, once its messages are here. `elsewhere`:
 * also what they did where the web does not show it.
 */
export function useNotes(
	key: string,
	elsewhere: boolean,
	room: Pick<RoomState, "messages" | "more" | "typing"> | undefined,
	loaded: boolean,
	timeZone: string,
): Notes | undefined {
	const first = room?.messages[0];
	const found = useDrawn(
		key,
		elsewhere,
		loaded
			? {
					messages: room?.messages ?? NONE,
					more: room?.more ?? false,
					typing: room?.typing ?? false,
				}
			: undefined,
		first && (room?.more || isStartOver(first)) ? first.at : undefined,
		nothing,
		timeZone,
	);
	return useMemo(
		() =>
			found && {
				shown: found.shown,
				draw: found.draw,
				among: (items) => found.kit.withNotes(items, found.shown.turns),
			},
		[found],
	);
}

/** What was said in a task's conversation: the empty answer that a run with nothing to say leaves is none. */
export function useHeard(
	messages: readonly TaskMessage[] | undefined,
): TaskMessage[] | undefined {
	return useMemo(
		() =>
			messages?.filter(
				({ from, text, files }) =>
					from !== "knight" || text.trim() || files?.length,
			),
		[messages],
	);
}

/**
 * What they did in a task's conversation; `messages` are none until they were read, and `reread` has
 * them read again.
 */
export function useTaskNotes(
	conversation: string | undefined,
	messages: readonly TaskSaid[] | undefined,
	{ more, typing, read }: Pick<TaskRead, "more" | "typing" | "read">,
	reread: () => void,
	timeZone: string,
): TaskNotes | undefined {
	const found = useDrawn(
		conversation === undefined ? undefined : `agenttask:${conversation}`,
		false,
		messages && { task: true, messages, more, typing, read },
		more ? messages?.[0]?.at : undefined,
		reread,
		timeZone,
	);
	return useMemo(
		() =>
			found && {
				shown: found.shown,
				among: (turns) =>
					found.kit.amongRows(turns, found.shown.turns, {
						at: ({ at, pending }) =>
							pending ? Number.POSITIVE_INFINITY : Date.parse(at ?? ""),
						id: ({ id }) => id,
						put: (turn): Turn => ({
							id: `notes:${turn.key}`,
							kind: "notes",
							author: "",
							// Below an answer it is a part of it, and begins no day.
							...(turn.alone && { at: turn.at }),
							body: found.draw(turn),
						}),
					}),
			},
		[found],
	);
}

/** The cards of the conversation `key`, whose messages are loaded back to `since`, or all of them. */
function useDrawn(
	key: string | undefined,
	elsewhere: boolean,
	talk: Said | undefined,
	since: string | undefined,
	reread: () => void,
	timeZone: string,
): Drawn | undefined {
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
		() =>
			kit && book && key !== undefined
				? new kit.NoteDesk(book, elsewhere ? [key, ELSEWHERE] : [key])
				: undefined,
		[kit, book, key, elsewhere],
	);
	useEffect(() => desk?.open(), [desk]);
	useSyncExternalStore(
		desk?.subscribe ?? never,
		() => desk?.revision ?? 0,
		() => 0,
	);
	const floor = !talk
		? undefined
		: since === undefined
			? Number.NEGATIVE_INFINITY
			: Date.parse(since);
	useEffect(() => {
		if (floor !== undefined) desk?.reach(floor);
	}, [desk, floor]);
	const dayOf = (iso: string) => dayKey(iso, timeZone);
	const shown =
		kit && desk && talk
			? desk.show(talk, dayOf(new Date().toISOString()), dayOf)
			: undefined;
	useEffect(() => desk?.fetch(reread));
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
						kit,
						shown,
						draw: (turn) =>
							createElement(kit.NoteTurn, { desk, turn, shown, key: turn.key }),
					}
				: undefined,
		[kit, desk, shown],
	);
}
