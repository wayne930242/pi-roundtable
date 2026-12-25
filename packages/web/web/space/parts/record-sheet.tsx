import { type FormEvent, useEffect, useState } from "react";
import { Dialog } from "../../components/dialog.tsx";
import { composingKey } from "../../lib/ime.ts";
import { translate as t } from "../../lib/messages.ts";
import type { OwnRow } from "../correction.ts";
import { useFollow, useSpace } from "../space-context.ts";
import { liveFields, type Typed, typedValue } from "../typed.ts";
import { toldValue } from "./bits.tsx";
import { Doubt } from "./doubt.tsx";
import { RecordFields } from "./record-fields.tsx";

/** One record in a sheet: what it holds can be changed, or the whole of it removed. */
export function RecordSheet({
	row,
	open,
	close,
}: {
	row: OwnRow;
	open: boolean;
	close(): void;
}) {
	const space = useSpace();
	const [found] = useState(() => space.correction(row.id).open(row));
	const words = useFollow(found);
	useEffect(() => {
		words.show(open);
		return () => words.show(false);
	}, [words, open]);
	const { kind, current, said, busy, newer, vals = row.vals } = words;
	if (!kind) return null;
	const typed: Typed = {
		...Object.fromEntries(
			liveFields(kind).map(({ id }) => [id, typedValue(vals[id])]),
		),
		...words.typed,
	};
	const leave = () => {
		words.leave();
		close();
	};
	/** He can have closed it, and opened another, before the answer is here. */
	const run = async (over: Promise<boolean>) => {
		if ((await over) && words.shown) close();
	};
	return (
		<Dialog
			open={open}
			title={t("Change this record")}
			holdsWords={busy || words.held}
			onClose={leave}
		>
			<form
				className="space-sheet"
				noValidate
				onSubmit={(event: FormEvent) => {
					event.preventDefault();
					if (!current?.gone) void run(words.save());
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter" && composingKey(event.nativeEvent))
						event.preventDefault();
				}}
			>
				<p className="space-small">
					{row.when}
					{row.by ? ` · ${t("Recorded by {name}", { name: row.by })}` : null}
				</p>
				<RecordFields
					kind={kind}
					prefix={`${space.id}-${row.id}`}
					typed={typed}
					faults={words.faults}
					locked={words.locked}
					whole
					write={(field, value) => words.write(field, value)}
				/>
				{said || newer.length ? (
					<div className="space-said" role="alert">
						{said}
						{newer.length ? (
							<dl>
								{newer.map((field) => (
									<div key={field.id}>
										<dt>{t("{name} says now", { name: field.name })}</dt>
										<dd>{toldValue(field, vals[field.id]) || t("None")}</dd>
									</div>
								))}
							</dl>
						) : (
							" "
						)}
						{newer.length || (current && !current.gone && words.held)
							? t("Save again to keep yours.")
							: null}
					</div>
				) : null}
				{words.doubt && (!busy || words.asking) ? (
					<Doubt
						busy={busy}
						signedOut={words.signedOut}
						again={() => void run(words.askAgain())}
						letGo={leave}
					/>
				) : current?.gone ? (
					<div className="space-ends">
						<button
							type="button"
							disabled={busy}
							aria-busy={busy || undefined}
							onClick={() => void run(words.touch("restore"))}
						>
							{t("Put it back")}
						</button>
					</div>
				) : (
					<div className="space-ends">
						<button
							type="button"
							className="secondary space-danger"
							disabled={busy}
							onClick={() => void run(words.touch("remove"))}
						>
							{t("Delete")}
						</button>
						<button type="submit" disabled={busy} aria-busy={busy || undefined}>
							{t("Save")}
						</button>
					</div>
				)}
			</form>
		</Dialog>
	);
}
