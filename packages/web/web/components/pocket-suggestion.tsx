import { type MouseEvent, useState } from "react";
import type { PocketSuggestion } from "../../src/api-types.ts";
import { translate as t } from "../lib/messages.ts";
import { changeParts } from "../lib/pocket-diff.ts";
import { useKnightName } from "../lib/pocket-knight.ts";
import { Face } from "./pocket-chip.tsx";

/** A change the knight proposes, under the paragraph it is for: what goes, what comes, and why. */
export function SuggestionCard({
	one,
	knight,
	arrived,
	take,
	decline,
	onMouseDown,
}: {
	one: PocketSuggestion;
	knight: string;
	/** It came while the note was open, and is let in rather than put there. */
	arrived: boolean;
	/** Resolves once it was answered; `byKey` says that no pointer pressed the button. */
	take(byKey: boolean): Promise<void>;
	decline(byKey: boolean): Promise<void>;
	/** On both buttons: what the press does to the focus. */
	onMouseDown(event: MouseEvent): void;
}) {
	const name = useKnightName(knight);
	const [busy, setBusy] = useState(false);
	const [enters] = useState(arrived);
	const answer = (how: typeof take) => (event: MouseEvent) => {
		if (busy) return;
		setBusy(true);
		how(event.detail === 0).finally(() => setBusy(false));
	};
	return (
		<div className="pocket-suggested" data-suggestion={one.id}>
			<section
				className="pocket-suggestion"
				data-enters={enters || undefined}
				aria-label={t("{name} suggests", { name })}
			>
				<header>
					<Face name={knight} size={22} />
					<b>{t("{name} suggests", { name })}</b>
				</header>
				<p className="pocket-change">
					{changeParts(one.before, one.after).map(({ kind, text }, at) =>
						kind === "cut" ? (
							// biome-ignore lint/suspicious/noArrayIndexKey: a part is its place in the paragraph, and holds no state
							<del key={at}>{text}</del>
						) : kind === "put" ? (
							// biome-ignore lint/suspicious/noArrayIndexKey: a part is its place in the paragraph, and holds no state
							<ins key={at}>{text}</ins>
						) : (
							text
						),
					)}
				</p>
				<p className="pocket-reason">{one.reason}</p>
				<p className="pocket-answers">
					<button
						type="button"
						aria-disabled={busy || undefined}
						onMouseDown={onMouseDown}
						onClick={answer(take)}
					>
						{t("Use this")}
					</button>
					<button
						type="button"
						className="secondary"
						aria-disabled={busy || undefined}
						onMouseDown={onMouseDown}
						onClick={answer(decline)}
					>
						{t("No thanks")}
					</button>
				</p>
			</section>
		</div>
	);
}
