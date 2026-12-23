import { useLayoutEffect, useRef, useState } from "react";
import { composingKey } from "../lib/ime.ts";
import { translate as t } from "../lib/messages.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import { putText } from "../lib/pocket-fields.ts";
import { useKnightName } from "../lib/pocket-knight.ts";
import { blocksOf, itemLine } from "../lib/pocket-text.ts";
import { BareTextArea } from "./bare-fields.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { useComposing } from "./pocket-body.tsx";

// What stands on the paper of an open note beside its text (`pocket-body.tsx`), on its page and in a conversation.

/** The title, one line that Enter leaves for the text. */
export function Title({
	book,
	id,
	title,
	done,
}: {
	book: PocketBook;
	id: string;
	title: string;
	done(): void;
}) {
	const field = useRef<HTMLTextAreaElement>(null);
	// Safari writes a field anew when its default changes, also under a word being composed.
	const [made] = useState(title);
	const typed = (node: HTMLTextAreaElement) => {
		const text = node.value.replace(/[\r\n]+/g, " ");
		if (text !== title) book.edit(id, { title: text });
	};
	const composing = useComposing(book, id, typed);
	useLayoutEffect(() => {
		const node = field.current;
		if (node && !composing.in(node)) putText(node, title);
	});
	return (
		<div className="pocket-title">
			<BareTextArea
				ref={field}
				rows={1}
				className="pocket-field"
				aria-label={t("Title")}
				placeholder={t("Title")}
				defaultValue={made}
				enterKeyHint="next"
				onInput={({ currentTarget }) => {
					if (!composing.in(currentTarget)) typed(currentTarget);
				}}
				onCompositionStart={({ currentTarget }) =>
					composing.start(currentTarget)
				}
				onCompositionEnd={({ currentTarget }) => composing.end(currentTarget)}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || composingKey(event.nativeEvent)) return;
					event.preventDefault();
					done();
				}}
			/>
		</div>
	);
}

/** The items of a drawn body that are the note's own; a block that draws a list has its own. */
const drawnItems = (root: HTMLElement) =>
	[...root.querySelectorAll("li")].filter((item) =>
		item.querySelector(
			":scope > input[type=checkbox], :scope > p > input[type=checkbox]",
		),
	);

/** The note as a message is drawn, with its blocks; a press on an item of its lists ticks it. */
export function Drawn({
	body,
	tick,
}: {
	body: string;
	tick(line: number): void;
}) {
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a press on the drawn list is a shortcut; the keyboard ticks the boxes of the written view
		<div
			className="pocket-read"
			onClick={({ target, currentTarget }) => {
				if (!(target instanceof Element) || target.closest("a, button")) return;
				const item = target.closest("li");
				const items = drawnItems(currentTarget);
				const boxes = blocksOf(body).filter((one) => one.kind === "check");
				const at = item ? items.indexOf(item) : -1;
				// Where the two do not count the same lists, a press would tick another line.
				if (at < 0 || items.length !== boxes.length) return;
				const line = itemLine(body, at);
				if (line !== undefined) tick(line);
			}}
		>
			<MessageMarkdown source={body} />
		</div>
	);
}

/** Two texts of the same lines: both are here until the person says which one stays. */
export function Clash({
	book,
	id,
	theirs,
	here,
	by,
}: {
	book: PocketBook;
	id: string;
	theirs: { title: string; body: string };
	here: boolean | undefined;
	/** The knight who wrote the other one. */
	by: string | undefined;
}) {
	const knight = useKnightName(by ?? null);
	return (
		<section className="pocket-clash" role="alert">
			<strong>
				{by
					? t("{name} also changed this note.", { name: knight })
					: here
						? t("This note was also changed on another page of this device.")
						: t("This note was also changed on another device.")}
			</strong>
			<div className="pocket-theirs">
				{theirs.title ? <b>{theirs.title}</b> : null}
				{theirs.body}
			</div>
			<p>
				<button type="button" onClick={() => book.choose(id, "both")}>
					{t("Keep both")}
				</button>
				<button
					type="button"
					className="secondary"
					onClick={() => book.choose(id, "mine")}
				>
					{t("Keep what is written below")}
				</button>
				<button
					type="button"
					className="secondary"
					onClick={() => book.choose(id, "theirs")}
				>
					{t("Take the other one")}
				</button>
			</p>
		</section>
	);
}
