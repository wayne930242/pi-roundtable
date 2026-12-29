import { useContext, useRef } from "react";
import type { RoomReply } from "../../src/api-types.ts";
import { listPreview } from "../../src/list-preview.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { translate as t } from "../lib/messages.ts";
import { ReaderContext, showMessage } from "../lib/reply-jump.ts";
import { toast } from "../lib/toast.ts";
import { Icon } from "./icons.tsx";

const REPLY_CSS = `
.reply-card {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	justify-content: center;
	gap: 0.1rem;
	box-sizing: border-box;
	min-width: 0;
	max-width: 100%;
	min-height: 0;
	padding: var(--space-1) var(--space-2);
	border: 0;
	border-inline-start: 3px solid var(--accent);
	border-radius: var(--radius-sm);
	background: var(--surface-2);
	color: var(--text);
	font-size: var(--text-sm);
	font-weight: normal;
	line-height: 1.4;
	text-align: start;
}

.reply-words {
	display: -webkit-box;
	overflow: hidden;
	max-width: 100%;
	overflow-wrap: anywhere;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 2;
}

.reply-author {
	overflow: hidden;
	max-width: 100%;
	color: var(--accent);
	font-weight: var(--weight-bold);
	text-overflow: ellipsis;
	white-space: nowrap;
}

.reply-words svg {
	vertical-align: -0.15em;
}

.bubble > .reply-card {
	margin-bottom: var(--space-2);
}

button.reply-card:hover:not(:disabled) {
	background: var(--surface-3);
}

/* In one's own bubble it is a shade over the bubble, in the bubble's own colour, as a quote is. */
.message[data-mine]:not([data-note]) .bubble > .reply-card,
.message[data-mine]:not([data-note]) .bubble > button.reply-card:hover:not(:disabled) {
	border-inline-start-color: color-mix(in srgb, currentColor 45%, transparent);
	background: light-dark(rgb(0 0 0 / 0.14), rgb(255 255 255 / 0.18));
	color: inherit;
}

.message[data-mine]:not([data-note]) .reply-author {
	color: inherit;
}

.reply-draft {
	display: flex;
	align-items: center;
	gap: var(--space-1);
	animation: chip-in var(--dur) var(--ease-spring) both;
}

.reply-draft > .reply-card {
	flex: 1;
}

/* The button to the newest message stands over the box: it goes up by the card's height, or it would lie over the card's cross. */
.to-end:has(~ * .reply-draft) {
	bottom: 10.25rem;
}

.message[data-lit] {
	content-visibility: visible;
}

.message[data-lit] .bubble {
	outline: 3px solid var(--accent);
	outline-offset: 3px;
}
`;

/** Who is replied to and the start of what they said, without Markdown's marks; a message of files alone names the first. */
function Lines({ reply }: { reply: RoomReply }) {
	if ("gone" in reply)
		return (
			<span className="reply-words">
				{t("This message is no longer available.")}
			</span>
		);
	const words = listPreview(reply.text);
	return (
		<>
			<span className="reply-author">{reply.author}</span>
			<span className="reply-words">
				{words ||
					(reply.file ? (
						<>
							<Icon name="file" size={14} /> {reply.file}
						</>
					) : null)}
			</span>
		</>
	);
}

/** The card over a reply's own words; pressing it goes to the message replied to and lights it a moment. */
export function ReplyCard({ reply }: { reply: RoomReply }) {
	installStyle("reply-card", REPLY_CSS);
	const reader = useContext(ReaderContext);
	const busy = useRef(false);
	if ("gone" in reply)
		return (
			<div className="reply-card" data-gone>
				<Lines reply={reply} />
			</div>
		);
	return (
		<button
			type="button"
			className="reply-card"
			title={t("Go to the message")}
			onClick={async (event) => {
				if (busy.current) return;
				busy.current = true;
				const there = await showMessage(event.currentTarget, reply.id, reader);
				busy.current = false;
				if (!there) toast(t("That message is not in this conversation."));
			}}
		>
			<Lines reply={reply} />
		</button>
	);
}

/** The card over a room's message box: what the next message replies to, until it is sent or dropped. */
export function ReplyDraft(props: {
	reply: RoomReply;
	/** The message is on its way, with this card. */
	sending: boolean;
	onDrop(): void;
}) {
	installStyle("reply-card", REPLY_CSS);
	return (
		<div className="reply-draft">
			<div className="reply-card">
				<Lines reply={props.reply} />
			</div>
			<button
				type="button"
				className="icon-button"
				aria-label={t("Do not reply to this message")}
				disabled={props.sending}
				onClick={props.onDrop}
			>
				<Icon name="close" size={16} />
			</button>
		</div>
	);
}
