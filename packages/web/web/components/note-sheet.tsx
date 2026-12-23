import { useEffect, useLayoutEffect, useRef } from "react";
import { translate as t } from "../lib/messages.ts";
import { cardOf, type NoteDesk } from "../lib/note-desk.ts";
import { reveal } from "../lib/note-glide.ts";
import type { NoteDeed } from "../lib/pocket-acts.ts";
import { putCaret } from "../lib/pocket-fields.ts";
import { usePocket } from "../lib/pocket-live.ts";
import { navigate } from "../lib/router.ts";
import { Quiet } from "./note-quiet.tsx";
import { type BodyHandle, PocketBody } from "./pocket-body.tsx";
import { Standing } from "./pocket-knight.tsx";
import { Clash, Title } from "./pocket-sheet.tsx";

/** The note, written in where it stands. It saves by itself, as the open note does. */
export function NoteSheet({ desk, deed }: { desk: NoteDesk; deed: NoteDeed }) {
	// Drawn with every letter, which the conversation around it is not.
	const book = usePocket() ?? desk.book;
	const { note } = deed;
	const root = useRef<HTMLDivElement>(null);
	const writer = useRef<BodyHandle>(undefined);
	useLayoutEffect(() => desk.sheet(), [desk]);
	useLayoutEffect(() => {
		const spot = desk.editing?.spot;
		if (!spot) writer.current?.focusEnd();
		else if ("title" in spot) {
			const field = root.current?.querySelector("textarea");
			if (field) putCaret(field, spot.title);
		} else writer.current?.focusAt(spot);
		const node = root.current;
		if (node) queueMicrotask(() => reveal(node));
	}, [desk]);
	useEffect(() => () => book.flush(note), [book, note]);
	const paper = book.paper(note);
	if (!paper) return null;
	return (
		<div className="note-card" data-wide="" data-paper={paper.color} ref={root}>
			{/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the paper around the text is a larger target for the last field, which the keyboard reaches itself */}
			<div
				className="note-paper"
				onClick={({ target, currentTarget }) => {
					if (target === currentTarget) writer.current?.focusEnd();
				}}
			>
				{paper.state === "clash" && paper.theirs ? (
					<Clash
						book={book}
						id={note}
						theirs={paper.theirs}
						here={paper.here}
						by={paper.by}
					/>
				) : null}
				<Title
					book={book}
					id={note}
					title={paper.title}
					done={() => writer.current?.focusStart()}
				/>
				<PocketBody
					book={book}
					id={note}
					body={paper.body}
					suggestions={paper.suggestions}
					knight={paper.knight ?? ""}
					handle={writer}
				/>
			</div>
			<div className="note-acts">
				<Standing paper={paper} />
				<Quiet
					press={() => {
						desk.left = cardOf(deed);
						desk.done();
						navigate("pocket", note);
					}}
				>
					{t("Open in the notebook")}
				</Quiet>
				<Quiet press={() => desk.done(".note-pen")}>{t("Fold")}</Quiet>
			</div>
		</div>
	);
}
