import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { RoomMessage, TaskStatusCardView } from "../../src/api-types.ts";
import { api, messageOf } from "../lib/api.ts";
import { store, useSelector } from "../lib/app-store.ts";
import type { ApprovalIndex } from "../lib/approval-index.ts";
import { type PrimaryItem, withApprovals } from "../lib/approval-timeline.ts";
import { useCharacters } from "../lib/characters.ts";
import { useConfig } from "../lib/config.ts";
import { dayKey, dayLabel } from "../lib/format.ts";
import { useLive } from "../lib/live.ts";
import type { Notes } from "../lib/note-live.ts";
import { ROOM_PAGE, timeline } from "../lib/rooms.ts";
import { withTaskStatus } from "../lib/task-status.ts";
import { toast } from "../lib/toast.ts";
import { type EndedUses, withUses } from "../lib/vault-places.ts";
import { ExactApprovalCard } from "./cards-approval.tsx";
import { LiveRow, MessageRow, PendingRow } from "./message-row.tsx";
import { RoomCardBody } from "./room-card.tsx";
import { TaskStatusCard } from "./task-status-card.tsx";

/** A pause this long between two messages of one author shows the author again. */
const PAUSE_MS = 5 * 60_000;

/**
 * Fetches a room's latest page on opening and after every reconnect, to be merged with what frames
 * brought. `loaded` turns true with the first page; `error` says why it could not.
 */
export function useRoomHistory(roomKey: string): {
	loaded: boolean;
	error: string | undefined;
} {
	const connects = useSelector((state) => state.connects);
	const [error, setError] = useState<string>();
	const [loaded, setLoaded] = useState(false);
	useEffect(() => {
		let current = true;
		api.messages(roomKey, undefined, ROOM_PAGE).then(
			(page) => {
				if (!current || connects !== store.getState().connects) return;
				store.dispatch({
					type: "history_loaded",
					room: roomKey,
					messages: page.messages,
					more: page.more,
					cards: page.cards,
					older: false,
				});
				setError(undefined);
				setLoaded(true);
			},
			(failure) => {
				if (current) setError(messageOf(failure));
			},
		);
		return () => {
			current = false;
		};
	}, [roomKey, connects]);
	return { loaded, error };
}

/** Fetches the page of messages older than the room's first one. */
export async function loadOlderMessages(roomKey: string): Promise<boolean> {
	const { rooms, connects } = store.getState();
	const first = rooms[roomKey]?.messages[0];
	if (!first) return false;
	try {
		const page = await api.messages(roomKey, first.id, ROOM_PAGE);
		if (connects !== store.getState().connects) return false;
		store.dispatch({
			type: "history_loaded",
			room: roomKey,
			messages: page.messages,
			more: page.more,
			cards: page.cards,
			older: true,
		});
		return true;
	} catch (failure) {
		toast(messageOf(failure), "danger");
		return false;
	}
}

/** The same for a reader of the log: only where there is an older page. */
export const olderPageOf = (roomKey: string) => async (): Promise<boolean> =>
	store.getState().rooms[roomKey]?.more === true &&
	(await loadOlderMessages(roomKey));

/** What a room's log adds around its messages: a divider before one, marks after one, or the message itself drawn another way. */
export interface RowDecor {
	/** The id of a trailing answer shown on an earlier card. */
	through?: number | undefined;
	before?(message: RoomMessage): ReactNode;
	after?(message: RoomMessage): ReactNode;
	/** Whether a message wears the unread frame. */
	unread?(message: RoomMessage): boolean;
	message?(
		message: RoomMessage,
		look: {
			header: boolean;
			enter: boolean;
			unread: boolean;
			timeZone: string;
		},
	): ReactNode;
}

interface Row {
	item: PrimaryItem;
	header: boolean;
	day: string | undefined;
}

const headerOf = (message: RoomMessage, before: RoomMessage | undefined) =>
	!before ||
	// A message between agents names no author, so the message after it names its own.
	before.intercom !== undefined ||
	before.kind !== message.kind ||
	before.author !== message.author ||
	Date.parse(message.at) - Date.parse(before.at) > PAUSE_MS;

/** The timeline with, for each stored message, whether it shows its author and whether a new day starts at it. */
function useRows(items: PrimaryItem[], timeZone: string, now: number): Row[] {
	return useMemo(() => {
		let before: RoomMessage | undefined;
		let lastDay: string | undefined;
		return items.map((item) => {
			if (item.kind === "task") {
				const at = item.task.placedAt;
				const day = dayKey(at, timeZone);
				const starts =
					day !== lastDay ? dayLabel(at, now, timeZone) : undefined;
				lastDay = day;
				before = undefined;
				return { item, header: true, day: starts };
			}
			if (item.kind === "notes" && item.turn.alone) {
				const { at } = item.turn;
				const day = dayKey(at, timeZone);
				const starts =
					day !== lastDay ? dayLabel(at, now, timeZone) : undefined;
				lastDay = day;
				before = undefined;
				return { item, header: true, day: starts };
			}
			if (item.kind === "approval" || item.kind === "use") before = undefined;
			if (item.kind !== "message")
				return { item, header: true, day: undefined };
			const day = dayKey(item.message.at, timeZone);
			const starts =
				day !== lastDay ? dayLabel(item.message.at, now, timeZone) : undefined;
			lastDay = day;
			const header = headerOf(item.message, before) || starts !== undefined;
			before = item.message;
			return { item, header, day: starts };
		});
	}, [items, timeZone, now]);
}

/** A message with the day's label above it when a new day starts there. */
function RowFragment(props: {
	day: string | undefined;
	children: React.ReactNode;
}) {
	return (
		<>
			{props.day ? (
				<li className="day" aria-hidden="true">
					<span>{props.day}</span>
				</li>
			) : null}
			{props.children}
		</>
	);
}

/**
 * The room's messages, cards and the turn in progress, as the room's own page lists them. The scene's
 * history sheet shows the same list, so a card answered there is the card answered in the room.
 */
export function RoomLog(props: {
	roomKey: string;
	/** Messages with an id above this slide in; those present when the room opened do not. */
	enterAfter: number | undefined;
	quotable: boolean;
	tasks?: readonly TaskStatusCardView[] | undefined;
	approvals?: ApprovalIndex | undefined;
	/** What knights did with this login's notes here. */
	notes?: Notes | undefined;
	/** Ended uses of vault notes. */
	uses?: EndedUses | undefined;
	decor?: RowDecor;
}) {
	const config = useConfig();
	const { now } = useLive();
	const parts = useSelector((state) => ({
		rooms: state.rooms,
		cards: state.cards,
		cardOrder: state.cardOrder,
	}));
	const characters = useCharacters();
	// A thread, or a room that takes no message, shows its blocks read only.
	const answerable = useSelector(
		(state) => state.rooms[props.roomKey]?.view?.readOnly === false,
	);
	const { notes, uses } = props;
	const items = useMemo(() => {
		const all = withApprovals(
			withTaskStatus(timeline(parts, props.roomKey), props.tasks ?? []),
			props.approvals,
		);
		return withUses(notes?.among(all) ?? all, uses?.cards ?? []);
	}, [parts, props.roomKey, props.tasks, props.approvals, notes, uses]);
	const rows = useRows(items, config.timeZone, now);
	return (
		<ol className="messages" data-read-through={props.decor?.through}>
			{rows.map((row) => {
				switch (row.item.kind) {
					case "approval":
						return (
							<li
								className="slot"
								data-approval-slot=""
								data-card={row.item.prompt}
								key={`approval:${row.item.ref}`}
							>
								<ExactApprovalCard
									card={row.item.approval}
									slot={row.item.prompt}
									timeZone={config.timeZone}
								/>
							</li>
						);
					case "notes":
						return (
							<RowFragment key={`notes:${row.item.turn.key}`} day={row.day}>
								{notes?.draw(row.item.turn)}
							</RowFragment>
						);
					case "use":
						return (
							<li className="slot" key={`use:${row.item.card.use.id}`}>
								{uses?.draw(row.item.card)}
							</li>
						);
					case "task":
						return (
							<RowFragment
								key={`task:${row.item.task.conversationId}`}
								day={row.day}
							>
								<TaskStatusCard
									card={row.item.task}
									timeZone={config.timeZone}
									now={now}
								/>
							</RowFragment>
						);
					case "message":
						return (
							<RowFragment key={`m${row.item.message.id}`} day={row.day}>
								{props.decor?.before?.(row.item.message)}
								{props.decor?.message?.(row.item.message, {
									header: row.header,
									enter:
										props.enterAfter !== undefined &&
										row.item.message.id > props.enterAfter,
									unread: props.decor?.unread?.(row.item.message) ?? false,
									timeZone: config.timeZone,
								}) ?? (
									<MessageRow
										message={row.item.message}
										character={
											row.item.message.agent
												? characters[row.item.message.agent]
												: undefined
										}
										header={row.header}
										enter={
											props.enterAfter !== undefined &&
											row.item.message.id > props.enterAfter
										}
										unread={props.decor?.unread?.(row.item.message) ?? false}
										timeZone={config.timeZone}
										quotable={props.quotable}
										answerable={answerable}
									/>
								)}
								{props.decor?.after?.(row.item.message)}
							</RowFragment>
						);
					case "card":
						return (
							<li
								key={`c${row.item.id}`}
								className="slot"
								data-enter
								data-card={row.item.id}
							>
								<RoomCardBody entry={row.item} timeZone={config.timeZone} />
							</li>
						);
					case "pending":
						return (
							<PendingRow
								key={`p${row.item.pending.id}`}
								pending={row.item.pending}
							/>
						);
					case "live":
						return (
							<LiveRow
								key={`l${row.item.message.live}`}
								message={row.item.message}
								character={
									row.item.message.agent
										? characters[row.item.message.agent]
										: undefined
								}
							/>
						);
					default:
						return null;
				}
			})}
		</ol>
	);
}
