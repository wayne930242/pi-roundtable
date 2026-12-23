import {
	useEffect,
	useId,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
import type { PocketAct } from "../../src/api-types.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import { installNoteStyle } from "../lib/note-card-style.ts";
import { cardOf } from "../lib/note-desk.ts";
import { redoCard, undoCard, unfoldDeed } from "../lib/note-doings.ts";
import { PastDesk } from "../lib/note-past.ts";
import { changePairs } from "../lib/note-rows.ts";
import {
	type Did,
	didOf,
	isUndone,
	type NoteDeed,
	undoable,
} from "../lib/pocket-acts.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import { useKnightName } from "../lib/pocket-knight.ts";
import type { Paper } from "../lib/pocket-paper.ts";
import { Icon } from "./icons.tsx";
import { Beside, pinLeft } from "./note-card.tsx";
import { Changes } from "./note-paper.tsx";
import { Quiet, useFocus } from "./note-quiet.tsx";
import { Cause } from "./note-turn.tsx";
import { Face } from "./pocket-chip.tsx";

/** What knights did with the open note. It is one line until the person asks for it, and nothing where none did anything. */
export function NotePast({ book, paper }: { book: PocketBook; paper: Paper }) {
	installNoteStyle();
	const { id } = paper;
	const desk = useMemo(() => new PastDesk(book, id), [book, id]);
	useEffect(() => desk.open(), [desk]);
	useSyncExternalStore(
		desk.subscribe,
		() => desk.revision,
		() => 0,
	);
	const [open, setOpen] = useState(false);
	const list = useId();
	useEffect(() => {
		if (open) desk.fetch();
	});
	const { deeds } = desk;
	if (!deeds.length) return null;
	return (
		<section className="note-past">
			<button
				type="button"
				aria-expanded={open}
				aria-controls={list}
				onClick={() => setOpen(!open)}
			>
				{t("Changed by knights")}
				<Icon name="chevron" size={16} />
			</button>
			<ol id={list} hidden={!open}>
				{open
					? deeds.map((deed) => (
							<li key={cardOf(deed)}>
								<Past desk={desk} deed={deed} paper={paper} />
							</li>
						))
					: null}
			</ol>
			{open && desk.more ? (
				<div className="note-acts">
					<Quiet busy={desk.reading} press={() => desk.older()}>
						{desk.reading ? t("Loading…") : t("Show earlier ones")}
					</Quiet>
				</div>
			) : null}
		</section>
	);
}

function wordsOf(did: Did, fields: PocketAct["fields"]): string {
	switch (did) {
		case "create":
			return t("Made this note");
		case "edit":
			return !fields.includes("body")
				? t("Changed the title")
				: fields.includes("title")
					? t("Changed the title and the text")
					: t("Changed the text");
		case "pin":
			return t("Pinned it");
		case "unpin":
			return t("Unpinned it");
		case "color":
			return t("Gave it another paper");
		case "archive":
			return t("Archived it");
		case "restore":
			return t("Brought it back");
		case "show":
			return t("Found it");
	}
}

/** One of them: who, what, what began it and when. A change of the words opens to what it changed. */
function Past({
	desk,
	deed,
	paper,
}: {
	desk: PastDesk;
	deed: NoteDeed;
	paper: Paper;
}) {
	const { timeZone } = useConfig();
	const card = cardOf(deed);
	const slot = useFocus(desk, card);
	const { acts } = deed;
	const [act] = acts;
	const name = useKnightName(act?.agent ?? null);
	if (!act) return null;
	const { open = false, busy, earlier, said } = desk.view(card);
	const did = didOf(acts, pinLeft(desk, deed, paper));
	const off = isUndone(acts);
	// Of two texts the person chooses first.
	const free = paper.state !== "clash";
	const undo =
		free && undoable(acts).length ? (
			<Quiet mark="undo" busy={busy} press={() => undoCard(desk, deed)}>
				{t("Undo")}
			</Quiet>
		) : null;
	const line = (
		<>
			<Face name={act.agent} size={22} />
			<span>
				{name} <b>{wordsOf(did, act.fields)}</b>
				<small>
					<Cause {...act} />
					<time dateTime={act.at}>{when(act.at, timeZone)}</time>
				</small>
			</span>
			{off ? <small>{t("Undone")}</small> : null}
		</>
	);
	const { titles, paragraphs } = changePairs(open ? desk.changesOf(acts) : []);
	return (
		<div className="note-slot" ref={slot}>
			<div className="note-line">
				{did === "edit" ? (
					<button
						type="button"
						className="note-open"
						aria-expanded={open}
						onClick={() =>
							open
								? desk.set(card, { open: false, earlier: undefined })
								: unfoldDeed(desk, deed)
						}
					>
						{line}
					</button>
				) : (
					<div className="note-open">{line}</div>
				)}
				{off && free ? (
					<Quiet mark="again" busy={busy} press={() => redoCard(desk, deed)}>
						{t("Undo the undo")}
					</Quiet>
				) : did === "edit" ? null : (
					undo
				)}
			</div>
			{did === "edit" && open ? (
				<>
					<Changes pairs={titles} />
					<Changes pairs={paragraphs} />
					{undo && !earlier ? (
						<div className="note-acts">
							<span className="note-gap" />
							{undo}
						</div>
					) : null}
				</>
			) : null}
			{earlier ? <Beside {...{ desk, deed, earlier }} /> : null}
			<p className="visually-hidden" role="status">
				{said}
			</p>
		</div>
	);
}
