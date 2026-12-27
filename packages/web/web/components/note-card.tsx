import {
	type KeyboardEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useSyncExternalStore,
} from "react";
import { composingKey } from "../lib/ime.ts";
import { translate as t } from "../lib/messages.ts";
import type { ActDesk } from "../lib/note-acts.ts";
import { cardOf, type NoteDesk, type Spot } from "../lib/note-desk.ts";
import {
	foldCard,
	keepEarlier,
	redoCard,
	turnOver,
	undoCard,
	unfoldCard,
} from "../lib/note-doings.ts";
import { appear } from "../lib/note-glide.ts";
import {
	changedLines,
	changePairs,
	MOST,
	movedOn,
	nameOf,
	paperRows,
	startOf,
} from "../lib/note-rows.ts";
import {
	type Did,
	didOf,
	hasPaper,
	isSettled,
	isUndone,
	type NoteDeed,
	type NoteSet,
	undoable,
} from "../lib/pocket-acts.ts";
import type { Paper } from "../lib/pocket-paper.ts";
import { itemLead } from "../lib/pocket-text.ts";
import { tickItem } from "../lib/pocket-write.ts";
import { navigate } from "../lib/router.ts";
import { Icon } from "./icons.tsx";
import { Changes, Rows, spotOf } from "./note-paper.tsx";
import { Quiet, useFocus } from "./note-quiet.tsx";
import { NoteSheet } from "./note-sheet.tsx";
import { standing } from "./pocket-chip.tsx";
import { Clash } from "./pocket-sheet.tsx";
import { VaultPreview } from "./vault-preview.tsx";

interface CardProps {
	desk: NoteDesk;
	turn: NoteSet;
	deed: NoteDeed;
	/** It is one of a pile. */
	piled: boolean;
	/** It shows its paper, and not one line. */
	open: boolean;
	/** There is room to write in the card; else the note opens over the conversation. */
	wide: boolean;
}

function lineOf(did: Did, off: boolean, name: string): string {
	switch (did) {
		case "create":
			return off
				? t("Took back “{name}”", { name })
				: t("Added “{name}”", { name });
		case "edit":
			return off
				? t("Put back “{name}”", { name })
				: t("Changed “{name}”", { name });
		case "pin":
		case "unpin":
			return (did === "pin") === off
				? t("Unpinned “{name}”", { name })
				: t("Pinned “{name}”", { name });
		case "archive":
		case "restore":
			return (did === "archive") === off
				? t("Brought back “{name}”", { name })
				: t("Archived “{name}”", { name });
		case "color":
			return off
				? t("“{name}” has its old paper again", { name })
				: t("“{name}” has another paper", { name });
		case "show":
			return t("Found “{name}”", { name });
	}
}

/** One note of a turn: a line, its paper with what can be done about it, or a sheet to write on. */
export function NoteCard(props: CardProps) {
	const { desk, deed, piled, open } = props;
	const { book } = desk;
	const card = cardOf(deed);
	const slot = useFocus(desk, card);
	// The conversation is not drawn at every letter, but each card of the note that is written in is.
	const paper = useSyncExternalStore(
		book.subscribe,
		() => book.paper(deed.note),
		() => undefined,
	);
	const { said, diff } = desk.view(card);
	const writing = desk.editing?.card === card;
	const side = writing ? "sheet" : !open ? "line" : diff ? "diff" : "paper";
	const drawn = useRef(side);
	useLayoutEffect(() => {
		if (drawn.current === side) return;
		drawn.current = side;
		const node = slot.current?.firstElementChild;
		if (node instanceof HTMLElement) appear(node, { opacity: 0.25 }, 170);
	}, [side, slot]);
	if (!paper) return null;
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Escape is a shortcut for the buttons it holds
		<div
			className="note-slot"
			data-note={deed.note}
			ref={slot}
			onKeyDown={(event: KeyboardEvent) => {
				if (event.key !== "Escape" || composingKey(event.nativeEvent)) return;
				if (!writing && !open) return;
				event.stopPropagation();
				if (writing) desk.done(".note-pen");
				else foldCard(desk, deed);
			}}
		>
			{writing ? (
				<NoteSheet desk={desk} deed={deed} />
			) : open ? (
				<Whole {...props} paper={paper} />
			) : (
				<Line {...props} paper={paper} />
			)}
			{piled ? null : (
				<p className="visually-hidden" role="status">
					{said}
				</p>
			)}
		</div>
	);
}

/** How the knight left the pin; until its act is read, as the note has it. */
export function pinLeft(
	desk: ActDesk,
	{ acts }: NoteDeed,
	paper: Paper,
): boolean {
	const told = desk
		.changesOf(acts)
		.findLast(({ after }) => after?.pinned !== undefined)?.after?.pinned;
	return told ?? paper.pinned !== isUndone(acts);
}

function Line({ desk, deed, piled, paper }: CardProps & { paper: Paper }) {
	const { acts } = deed;
	const card = cardOf(deed);
	const { busy } = desk.view(card);
	const did = didOf(acts, pinLeft(desk, deed, paper));
	const off = isUndone(acts);
	const name = nameOf(paper);
	const mark =
		did === "pin" || did === "unpin"
			? "pin"
			: did === "archive" || did === "restore"
				? "archive"
				: undefined;
	return (
		<div className="note-line">
			<button
				type="button"
				className="note-open"
				aria-expanded={false}
				onClick={() => unfoldCard(desk, deed, piled)}
			>
				{mark ? (
					<Icon name={mark} size={15} />
				) : (
					<i className="note-swatch" data-paper={paper.color} />
				)}
				<span>{piled ? name : lineOf(did, off, name)}</span>
				{piled ? <Fate {...{ desk, deed, off }} /> : null}
			</button>
			{piled ? null : off ? (
				<Quiet mark="again" busy={busy} press={() => redoCard(desk, deed)}>
					{t("Undo the undo")}
				</Quiet>
			) : hasPaper(did) ? null : (
				<Quiet mark="undo" busy={busy} press={() => undoCard(desk, deed)}>
					{t("Undo")}
				</Quiet>
			)}
		</div>
	);
}
/** What became of a note of a pile, where that is not what became of all. */
function Fate({
	desk,
	deed,
	off,
}: {
	desk: NoteDesk;
	deed: NoteDeed;
	off: boolean;
}) {
	if (off) return <small>{t("Undone")}</small>;
	return desk.leftAlone(deed.note) ? <small>{t("Left alone")}</small> : null;
}

function Whole(props: CardProps & { paper: Paper }) {
	const { desk, turn, deed, piled, wide, paper } = props;
	const { acts } = deed;
	const { title, body, archived } = paper;
	const card = cardOf(deed);
	const { busy, diff, earlier } = desk.view(card);
	const did = didOf(acts, pinLeft(desk, deed, paper));
	const off = isUndone(acts);
	const changes = desk.changesOf(acts);
	const write = (spot?: Spot) => {
		if (wide) return desk.edit(turn, deed, piled, spot);
		desk.left = card;
		navigate("pocket", deed.note);
	};
	const torn = paper.state === "clash" && paper.theirs;
	if (paper.vault) {
		const show = () => {
			desk.left = card;
			navigate("pocket", deed.note);
		};
		return (
			<div className="note-card" data-paper={paper.color}>
				<button
					type="button"
					className="note-paper vault-preview"
					onClick={show}
				>
					<VaultPreview title={title} vault={paper.vault} talk />
				</button>
				<div className="note-acts">
					<Quiet press={show}>{t("Open in notebook")}</Quiet>
					<span className="note-gap" />
					<Quiet press={() => foldCard(desk, deed)}>{t("Fold")}</Quiet>
				</div>
			</div>
		);
	}
	return (
		<div className="note-card" data-paper={paper.color}>
			{/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a press on the paper opens it at that word; the keyboard has the pencil on it */}
			<div
				className="note-paper"
				data-bare={(!title.trim() && !diff) || undefined}
				data-gone={archived || undefined}
				onClick={(event) => {
					if (archived || !(event.target instanceof Element)) return;
					if (event.target.closest("button")) return;
					// Words that were marked are to be copied.
					if (String(window.getSelection() ?? "")) return;
					write(diff ? undefined : spotOf(event, paper));
				}}
			>
				{archived ? null : (
					<button
						type="button"
						className="note-pen"
						aria-label={t("Edit “{name}”", { name: nameOf(paper) })}
						onClick={() => write()}
					>
						<Icon name="edit" size={17} />
					</button>
				)}
				{torn ? (
					<Clash
						book={desk.book}
						id={deed.note}
						theirs={torn}
						here={paper.here}
						by={paper.by}
					/>
				) : null}
				{diff ? (
					<Diff title={title} changes={changes} />
				) : (
					<>
						{paper.pinned ? (
							<Icon
								name="pin"
								size={16}
								className="note-pinned"
								role="img"
								aria-hidden={false}
								aria-label={t("Pinned")}
							/>
						) : null}
						{title.trim() ? <h3>{title}</h3> : null}
						<Preview
							body={body}
							bare={!title.trim()}
							changes={off ? [] : changes}
							tick={
								archived
									? undefined
									: (line) => tickItem(desk.book, deed.note, body, line)
							}
						/>
					</>
				)}
				{paper.state === "saved" || paper.state === "saving" ? null : (
					<span className="pocket-unsent" data-state={paper.state}>
						{standing(paper)}
					</span>
				)}
			</div>
			{earlier ? (
				<Beside {...{ desk, deed, earlier }} />
			) : (
				<>
					{archived ? (
						<p className="note-after">{t("This note is in the archive")}</p>
					) : did === "edit" && !off && movedOn(changes, paper) ? (
						<p className="note-after">
							{t("Changed again since. This is how it is now.")}
						</p>
					) : null}
					<div className="note-acts">
						{did === "edit" && !off ? (
							<Quiet mark="diff" busy={busy} press={() => turnOver(desk, deed)}>
								{diff ? t("See it as it is") : t("See what changed")}
							</Quiet>
						) : null}
						<span className="note-gap" />
						{torn ? null : off ? (
							<Quiet
								mark="again"
								busy={busy}
								press={() => redoCard(desk, deed)}
							>
								{t("Undo the undo")}
							</Quiet>
						) : undoable(acts).length ? (
							<Quiet mark="undo" busy={busy} press={() => undoCard(desk, deed)}>
								{t("Undo")}
							</Quiet>
						) : null}
						<Quiet press={() => foldCard(desk, deed)}>
							{piled || isSettled(acts) || !hasPaper(did)
								? t("Fold")
								: t("Got it")}
						</Quiet>
					</div>
				</>
			)}
		</div>
	);
}

function Preview({
	body,
	bare,
	changes,
	tick,
}: {
	body: string;
	bare: boolean;
	changes: ReturnType<NoteDesk["changesOf"]>;
	tick: ((line: number) => void) | undefined;
}) {
	const rows = useMemo(() => paperRows(body), [body]);
	if (!rows.length)
		return bare ? <p className="pocket-faint">{t("Empty note")}</p> : null;
	const start =
		rows.length > MOST ? startOf(rows, changedLines(changes, body)) : 0;
	return <Rows rows={rows} start={start} tick={tick} />;
}

function Diff({
	title,
	changes,
}: {
	title: string;
	changes: ReturnType<NoteDesk["changesOf"]>;
}) {
	const { titles, paragraphs } = changePairs(changes);
	return (
		<>
			{titles.length ? (
				<Changes pairs={titles} />
			) : title.trim() ? (
				<h3>{title}</h3>
			) : null}
			<Changes pairs={paragraphs} />
		</>
	);
}

/** What stood where the person has written since: nothing was put over their words. */
export function Beside({
	desk,
	deed,
	earlier: { title, body },
}: {
	desk: ActDesk;
	deed: NoteDeed;
	earlier: { title?: string; body?: string };
}) {
	const text = [title, body]
		.filter((one) => one !== undefined)
		.flatMap((one) => one.split("\n"))
		.map((line) => line.slice(itemLead(line).length))
		.join("\n");
	return (
		<div className="note-earlier" tabIndex={-1}>
			{desk.rewritten}
			<br />
			{text.trim() ? (
				<>
					{t("It said:")}
					<q>{text}</q>
				</>
			) : (
				t("This paragraph was not there before.")
			)}
			<div className="note-acts">
				{text.trim() ? (
					<Quiet press={() => keepEarlier(desk, deed)}>
						{t("Keep that as a note of its own")}
					</Quiet>
				) : null}
				<span className="note-gap" />
				<Quiet press={() => foldCard(desk, deed)}>{t("Not needed")}</Quiet>
			</div>
		</div>
	);
}
