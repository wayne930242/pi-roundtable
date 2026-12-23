import { useEffect, useRef, useState } from "react";
import { translate as t } from "../lib/messages.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import { invite, problemOf, useKnightName } from "../lib/pocket-knight.ts";
import type { Paper } from "../lib/pocket-paper.ts";
import { toast } from "../lib/toast.ts";
import { useKnights } from "./knight-picker.tsx";
import { Face } from "./pocket-chip.tsx";
import { Sheet } from "./sheet.tsx";

/** Asks a knight to write along with a note, or says who does and lets it go. */
export function PocketKnightSheet({
	open,
	book,
	paper,
	onClose,
}: {
	open: boolean;
	book: PocketBook;
	paper: Paper;
	onClose(): void;
}) {
	const { id } = paper;
	const [asking, setAsking] = useState(false);
	const [problem, setProblem] = useState<string>();
	/** Another knight was there before the one that was asked. */
	const [late, setLate] = useState(false);
	// What was asked for changes the note before the sheet has slid away; it goes as it was.
	const seen = useRef(paper.knight);
	if (open && !asking) seen.current = paper.knight;
	const knight = seen.current;
	const name = useKnightName(knight);
	const knights = useKnights();
	useEffect(() => {
		if (!open) return;
		setAsking(false);
		setProblem(undefined);
		setLate(false);
	}, [open]);

	const ask = async (request: () => Promise<boolean>) => {
		if (asking) return;
		setAsking(true);
		setProblem(undefined);
		try {
			if (await request()) return onClose();
			setLate(true);
		} catch (failure) {
			setProblem(problemOf(failure));
		}
		setAsking(false);
	};
	return (
		<Sheet
			open={open}
			title={
				knight === null
					? t("Invite a knight to write along")
					: t("{name} is writing along", { name })
			}
			onClose={onClose}
		>
			<div className="pocket-invite" aria-busy={asking || undefined}>
				<p>
					{knight === null
						? t(
								"While it writes along, the knight reads only this note and only makes suggestions. In a conversation, every knight can read and change all your notes. A note has one knight at a time.",
							)
						: t(
								"Each time you open this note, the knight reads on and suggests what comes to mind. A suggestion changes nothing until you press “Use this”. Once you close the note, it stops.",
							)}
				</p>
				{late && knight !== null ? (
					<p role="alert">
						{t("{name} is here already. A note has one knight at a time.", {
							name,
						})}
					</p>
				) : null}
				{problem ? <p role="alert">{problem}</p> : null}
				{knight === null ? (
					<div className="pocket-knights">
						{knights.map((one) => (
							<button
								key={one.name}
								type="button"
								aria-disabled={asking || undefined}
								onClick={() => ask(() => invite(book, id, one.name))}
							>
								<Face name={one.name} size={40} />
								<span>{one.displayName}</span>
							</button>
						))}
					</div>
				) : (
					<div className="pocket-make-actions">
						<button
							type="button"
							className="secondary"
							aria-disabled={asking || undefined}
							onClick={() =>
								ask(async () => {
									await book.sendAway(id);
									toast(t("{name} left and no longer reads along", { name }));
									return true;
								})
							}
						>
							{t("Ask it to leave")}
						</button>
						<button type="button" onClick={onClose}>
							{t("Keep writing together")}
						</button>
					</div>
				)}
			</div>
		</Sheet>
	);
}
