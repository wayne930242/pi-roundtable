import { Fragment, type ReactNode, useLayoutEffect, useRef } from "react";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { useHeard, useTaskNotes } from "../lib/note-live.ts";
import { driftOf, type Place, placeIn } from "../lib/reading-place.ts";
import { useStickToEnd } from "../lib/stick-to-end.ts";
import type { TaskAgent, TaskMessage } from "../lib/task-workspace.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { MessageMarkdown } from "./message-markdown.tsx";
import { ReadingPosition } from "./reading-position.tsx";
import { TaskPortrait } from "./task-index.tsx";
import type { Turn } from "./turns.tsx";

/** Where a page is opened: at a message, or at a distance from its start; none is its end. */
type Opening = Place | number | undefined;

/**
 * The scroller of a campaign's page. It opens where the person left it, else at a request that waits
 * for them, else at its end, and stands there while cards and requests come in, until they move it.
 */
function useOpening(place: string, requests: number | undefined) {
	const scroller = useRef<HTMLDivElement>(null);
	const { away, onScroll, adjust, restore, moved } = useStickToEnd(scroller);
	const board = useWorkVisit()?.memory.board;
	const opening = useRef<Opening>(
		board?.places.get(place) ?? board?.position.get(place),
	);
	const stand = () => {
		const box = scroller.current;
		if (!box) return;
		const to = opening.current;
		if (typeof to === "number") return restore(to);
		const drift = to && driftOf(box, to);
		restore(drift === undefined ? box.scrollHeight : box.scrollTop + drift);
	};
	/** The requests were read, so that a later one does not move the page. */
	const known = useRef(false);
	useLayoutEffect(() => {
		if (!board || known.current) return;
		known.current = requests !== undefined;
		if (moved.current) return;
		if (requests) opening.current ??= 0;
		stand();
	});
	useLayoutEffect(() => {
		const box = scroller.current;
		if (!board || !box) return;
		return () => {
			// Where the page put the view is no place of the person's.
			if (!moved.current) return;
			const now = placeIn(box);
			if (now) board.places.set(place, now);
			else board.places.delete(place);
			board.position.set(place, box.scrollTop);
		};
	}, [board, place, moved]);
	return {
		scroller,
		away,
		onScroll,
		/** Something above or below what is read changed its height; `pressed`: by the person's hand. */
		settle(delta: number, pressed: boolean) {
			if (pressed || moved.current || opening.current === undefined)
				adjust(delta);
			else stand();
		},
	};
}

/** What was said in a campaign, with the cards of the notes its knight worked on. */
export function CampaignSaid({
	place,
	requests,
	cid,
	knight,
	messages,
	typing,
	read,
	reread,
	before,
	children,
}: {
	/** Names the page, for the place it was left at. */
	place: string;
	/** How many requests wait for the person above it; none before that is known. */
	requests: number | undefined;
	cid: string;
	knight: TaskAgent;
	messages: readonly TaskMessage[];
	/** The knight works in it now. */
	typing: boolean;
	/** When the last reading of the messages began. */
	read: number;
	reread(): void;
	/** What stands above the first message. */
	before: ReactNode;
	/** What stands below the last one. */
	children: ReactNode;
}) {
	const { scroller, away, onScroll, settle } = useOpening(place, requests);
	const { timeZone } = useConfig();
	const heard = useHeard(messages) ?? [];
	const notes = useTaskNotes(
		cid,
		heard,
		{ more: false, typing, read },
		reread,
		timeZone,
	);
	const turns = heard.map((message): Turn => {
		const mine = message.from !== "knight";
		return {
			id: message.id,
			kind: mine ? "mine" : "other",
			author: mine ? "" : knight.name,
			at: message.at,
			body: <Message message={message} knight={knight} />,
		};
	});
	return (
		<div className="task-content" ref={scroller} onScroll={onScroll}>
			{before}
			<ReadingPosition
				scroller={scroller}
				notes={notes?.shown}
				away={away}
				adjust={(delta) => settle(delta, !!notes?.shown.moves)}
			>
				<ol className="messages campaign-said">
					{(notes?.among(turns) ?? turns).map(({ id, body }) => (
						<Fragment key={id}>{body}</Fragment>
					))}
				</ol>
			</ReadingPosition>
			{children}
		</div>
	);
}

function Message({
	message: { id, from, text, files },
	knight,
}: {
	message: TaskMessage;
	knight: TaskAgent;
}) {
	return (
		<li className="campaign-message" data-mid={id} data-from={from}>
			{from === "knight" && <TaskPortrait agent={knight} size={28} />}
			<div>
				{from !== "you" && (
					<small>{from === "knight" ? knight.name : t("Handoff")}</small>
				)}
				{from === "handoff" ? (
					<div className="work-text">{text}</div>
				) : (
					<MessageMarkdown source={text} />
				)}
				{files?.map((file) => (
					<a
						key={file.href}
						className="task-file"
						href={file.href}
						download={file.name}
					>
						{file.name}
					</a>
				))}
			</div>
		</li>
	);
}
