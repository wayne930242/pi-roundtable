import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { PocketAct } from "../../src/api-types.ts";
import { useConfig } from "../lib/config.ts";
import { clock, dayKey } from "../lib/format.ts";
import { useMedia } from "../lib/media.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { installNoteStyle } from "../lib/note-card-style.ts";
import { cardOf, type NoteDesk, pileOf, type Shown } from "../lib/note-desk.ts";
import { foldPile, leftAlone, redoPile, undoPile } from "../lib/note-doings.ts";
import { appear } from "../lib/note-glide.ts";
import {
	APART,
	didOf,
	isSettled,
	isUndone,
	type NoteSet,
	undoable,
} from "../lib/pocket-acts.ts";
import { useKnightName } from "../lib/pocket-knight.ts";
import { Icon } from "./icons.tsx";
import { NoteCard } from "./note-card.tsx";
import { Quiet, useFocus } from "./note-quiet.tsx";
import { Face } from "./pocket-chip.tsx";

/** What one turn of a knight did with the notes, below its answer, or by itself where it gave none. */
export function NoteTurn({
	desk,
	turn,
	shown: { day },
}: {
	desk: NoteDesk;
	turn: NoteSet;
	shown: Shown;
}) {
	installNoteStyle();
	const { timeZone } = useConfig();
	const wide = useMedia("(min-width: 1024px)");
	const row = useRef<HTMLLIElement>(null);
	const dayOf = (iso: string) => dayKey(iso, timeZone);
	// biome-ignore lint/correctness/useExhaustiveDependencies: only once, however often its place changes
	useLayoutEffect(() => {
		if (desk.arrived(turn))
			appear(
				row.current,
				{ opacity: 0, transform: "translate3d(0, 10px, 0) scale(.985)" },
				260,
			);
	}, []);
	const { editing } = desk;
	const here = turn.cards.some((one) => cardOf(one) === editing?.card);
	const piled = here ? editing?.piled === true : turn.cards.length > APART;
	const cards = turn.cards.map((deed) => (
		<NoteCard
			key={cardOf(deed)}
			{...{ desk, turn, deed, piled, wide }}
			open={desk.stands(turn, deed, { piled, day, dayOf })}
		/>
	));
	return (
		<li
			className="note-turn"
			data-notes={turn.key}
			data-alone={turn.alone || undefined}
			ref={row}
		>
			{turn.alone ? <By turn={turn} timeZone={timeZone} /> : null}
			{piled ? (
				<Pile desk={desk} turn={turn} open={desk.lies(turn, day, dayOf)}>
					{cards}
				</Pile>
			) : (
				cards
			)}
		</li>
	);
}

/** Whose turn it was, what began it or where, and when: what no message here says of it. */
function By({
	turn: { agent, caller, cause, surface, at },
	timeZone,
}: {
	turn: NoteSet;
	timeZone: string;
}) {
	const name = useKnightName(agent);
	return (
		<div className="note-by">
			<Face name={agent} size={30} />
			<strong>{name}</strong>
			<Cause caller={caller} cause={cause} surface={surface} />
			<time dateTime={at}>{clock(at, timeZone)}</time>
		</div>
	);
}

/** What began a turn that no message here did, and that it was on Discord. */
export function Cause({
	caller,
	cause,
	surface,
}: Pick<PocketAct, "caller" | "cause" | "surface">) {
	return (
		<>
			{caller ? (
				<span>
					{cause === "schedule" ? (
						<Icon name="schedules" size={14} />
					) : cause === "hook" ? (
						<Icon name="bolt" size={14} />
					) : null}
					{cause === "schedule"
						? t("Schedule “{name}”", { name: caller })
						: t("Started by “{name}”", { name: caller })}
				</span>
			) : null}
			{surface === "discord" ? <span>Discord</span> : null}
		</>
	);
}

/** Many notes of one turn, as one thing to look at and to undo. */
function Pile({
	desk,
	turn,
	open,
	children,
}: {
	desk: NoteDesk;
	turn: NoteSet;
	open: boolean;
	children: ReactNode;
}) {
	const pile = pileOf(turn);
	const slot = useFocus(desk, pile);
	const { busy, list = false, stuck, said } = desk.view(pile);
	const { cards } = turn;
	const count = cards.length;
	const undone = cards.filter(({ acts }) => isUndone(acts)).length;
	const left = cards.filter(
		({ note, acts }) => undoable(acts).length > 0 && !stuck?.has(note),
	).length;
	// With one left alone the rest is undone, and that is what can be taken back.
	const off = undone > 0 && !left;
	const kinds = new Set(cards.map(({ acts }) => didOf(acts, true)));
	const [only] = kinds;
	const words =
		off && undone === count
			? plural(count, "Undid {count} note", "Undid {count} notes")
			: kinds.size > 1
				? plural(count, "Worked on {count} note", "Worked on {count} notes")
				: only === "create"
					? plural(count, "Added {count} note", "Added {count} notes")
					: only === "archive"
						? plural(count, "Archived {count} note", "Archived {count} notes")
						: only === "show"
							? plural(count, "Found {count} note", "Found {count} notes")
							: plural(count, "Changed {count} note", "Changed {count} notes");
	const again = (
		<Quiet mark="again" busy={busy} press={() => redoPile(desk, turn)}>
			{t("Undo the undo")}
		</Quiet>
	);
	const settled = cards.every(({ acts }) => isSettled(acts));
	return (
		<div className="note-slot" ref={slot}>
			{open ? (
				<div className="note-card">
					<button
						type="button"
						className="note-pile"
						aria-expanded={list}
						onClick={() =>
							desk.set(pile, { open: true, list: !list }, ".note-pile")
						}
					>
						<span className="note-fan" aria-hidden="true">
							{cards.slice(0, APART).map(({ note }) => (
								<i key={note} data-paper={desk.book.paper(note)?.color} />
							))}
						</span>
						<span>
							{words}
							<Touched
								{...{ turn, only: kinds.size === 1 ? only : undefined }}
							/>
						</span>
						<Icon name="chevron" size={18} />
					</button>
					{off && stuck?.size ? (
						<p className="note-after">{leftAlone(undone, stuck.size)}</p>
					) : null}
					<div className="note-acts">
						<span className="note-gap" />
						{off ? (
							again
						) : left ? (
							<Quiet mark="undo" busy={busy} press={() => undoPile(desk, turn)}>
								{t("Undo all")}
							</Quiet>
						) : null}
						<Quiet press={() => foldPile(desk, turn)}>
							{settled ? t("Fold") : t("Got it")}
						</Quiet>
					</div>
					{list ? <div className="note-many">{children}</div> : null}
				</div>
			) : (
				<div className="note-line">
					<button
						type="button"
						className="note-open"
						aria-expanded={false}
						onClick={() => desk.set(pile, { open: true }, ".note-pile")}
					>
						<Icon name="paper" size={15} />
						<span>{words}</span>
					</button>
					{off ? again : null}
				</div>
			)}
			<p className="visually-hidden" role="status">
				{said}
			</p>
		</div>
	);
}

/** What of the notes was changed, where all were changed. */
function Touched({ turn, only }: { turn: NoteSet; only: string | undefined }) {
	if (only !== "edit") return null;
	const fields = new Set(
		turn.cards.flatMap(({ acts }) => acts.flatMap((act) => act.fields)),
	);
	const [title, body] = [fields.has("title"), fields.has("body")];
	return (
		<small>
			{title && body
				? t("Titles and text")
				: title
					? t("Only the titles")
					: t("Only the text")}
		</small>
	);
}
