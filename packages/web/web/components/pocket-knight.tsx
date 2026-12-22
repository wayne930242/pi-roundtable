import { lazy, Suspense, useEffect, useState } from "react";
import { useSelector } from "../lib/app-store.ts";
import { translate as t } from "../lib/messages.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import { useKnightName } from "../lib/pocket-knight.ts";
import type { Paper } from "../lib/pocket-paper.ts";
import { Icon } from "./icons.tsx";
import { Face, standing } from "./pocket-chip.tsx";

const PocketKnightSheet = lazy(() =>
	import("./pocket-knight-sheet.tsx").then((m) => ({
		default: m.PocketKnightSheet,
	})),
);

/** The knight beside the note, or the way to ask one there. */
export function KnightButton({
	book,
	paper,
}: {
	book: PocketBook;
	paper: Paper;
}) {
	const { knight } = paper;
	const name = useKnightName(knight);
	const [open, setOpen] = useState(false);
	const [asked, setAsked] = useState(false);
	return (
		<>
			<button
				type="button"
				className="icon-button pocket-guest"
				aria-haspopup="dialog"
				aria-label={
					knight === null
						? t("Invite a knight to write along")
						: t("{name} is writing along", { name })
				}
				onClick={() => {
					setAsked(true);
					setOpen(true);
				}}
			>
				{knight === null ? (
					<Icon name="invite" />
				) : (
					<Face name={knight} size={30} />
				)}
			</button>
			{asked ? (
				<Suspense fallback={null}>
					<PocketKnightSheet
						open={open}
						book={book}
						paper={paper}
						onClose={() => setOpen(false)}
					/>
				</Suspense>
			) : null}
		</>
	);
}

/** How long a word that passes still stands after what it says is over. */
const LAST_MS = 900;

/** Where the note stands: its saving, and beside a knight what that one waits for or does. */
export function Standing({ paper }: { paper: Paper }) {
	const { knight, state } = paper;
	const name = useKnightName(knight);
	// A reading ends with the connection, and the page is not told of it.
	const online = useSelector((now) => now.connection === "open");
	const looking = paper.looking && online;
	const quiet = state === "saved" || state === "saving";
	const beside = quiet && knight !== null;
	const passes = beside && (looking || state === "saving");
	const words = !beside
		? standing(paper)
		: state === "saving"
			? t("Waiting for you to pause")
			: looking
				? t("{name} is thinking", { name })
				: paper.unable
					? t("{name} cannot read this note now", { name })
					: t("{name} can see this note too", { name });
	// Between one passing word and the next the resting one would only flicker.
	const [passing, setPassing] = useState<string>();
	useEffect(() => {
		if (passes) return setPassing(words);
		if (!beside) return setPassing(undefined);
		const over = setTimeout(() => setPassing(undefined), LAST_MS);
		return () => clearTimeout(over);
	}, [passes, beside, words]);
	return (
		<span
			className="pocket-state"
			data-state={state}
			data-knight={beside || undefined}
			role={quiet ? undefined : "status"}
		>
			{beside && !passes ? (passing ?? words) : words}
		</span>
	);
}
