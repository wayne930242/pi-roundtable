import { Fragment, type RefObject } from "react";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { useHeard, useTaskNotes } from "../lib/note-live.ts";
import type { TaskAgent, TaskMessage } from "../lib/task-workspace.ts";
import { MessageMarkdown } from "./message-markdown.tsx";
import { ReadingPosition } from "./reading-position.tsx";
import { TaskPortrait } from "./task-index.tsx";
import type { Turn } from "./turns.tsx";

/** What was said in a campaign, with the cards of the notes its knight worked on. */
export function CampaignSaid({
	cid,
	knight,
	messages,
	typing,
	read,
	reread,
	scroller,
	away,
	adjust,
}: {
	cid: string;
	knight: TaskAgent;
	messages: readonly TaskMessage[];
	/** The knight works in it now. */
	typing: boolean;
	/** When the last reading of the messages began. */
	read: number;
	reread(): void;
	scroller: RefObject<HTMLDivElement | null>;
	/** The person is not at the end. */
	away: boolean;
	adjust(delta: number): void;
}) {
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
		<ReadingPosition
			scroller={scroller}
			notes={notes?.shown}
			away={away}
			adjust={adjust}
		>
			<ol className="messages campaign-said">
				{(notes?.among(turns) ?? turns).map(({ id, body }) => (
					<Fragment key={id}>{body}</Fragment>
				))}
			</ol>
		</ReadingPosition>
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
