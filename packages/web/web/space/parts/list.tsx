import { type FormEvent, useRef } from "react";
import type { QueryRow } from "../../../src/space/types.ts";
import { Checkbox, TextField } from "../../components/fields.tsx";
import { Icon } from "../../components/icons.tsx";
import { composingKey } from "../../lib/ime.ts";
import { translate as t } from "../../lib/messages.ts";
import { useFollow, useSpace } from "../space-context.ts";
import { PartHead, unread, useShownRows } from "./bits.tsx";
import { Doubt } from "./doubt.tsx";
import { record } from "./entry.tsx";
import { NoneLeft, RowCount } from "./extra/narrowed.tsx";
import type { PartView } from "./registry.tsx";

export function ListPart(props: PartView<"List">) {
	const { title, query, text, check, add, where } = props;
	const space = useSpace();
	const { missing, note } = unread(space, [query]);
	const all = space.answers[query]?.rows ?? [];
	const rows = useShownRows(space, all, where);
	const may = space.owner && !space.view?.archivedAt;
	const words = (row: QueryRow) => {
		const value = row.vals[text];
		return value === undefined ? row.text : `${value}`;
	};
	return (
		<>
			<PartHead title={title}>
				{rows.length ? (
					<p className="space-read">
						<b>
							{t("{done} of {count}", {
								done: rows.filter((row) => space.ticked(row, check)).length,
								count: rows.length,
							})}
						</b>
					</p>
				) : null}
			</PartHead>
			<RowCount space={space} where={where} rows={rows} all={all} />
			{rows.length ? (
				<ul className="space-ticks">
					{rows.map((row) => (
						<li key={row.id} data-new={space.newest === row.id || undefined}>
							<label className="space-tick">
								<Checkbox
									checked={space.ticked(row, check)}
									disabled={!may}
									onChange={(event) =>
										void space.tick(row, check, event.target.checked)
									}
								/>
								<span>{words(row)}</span>
							</label>
						</li>
					))}
				</ul>
			) : missing ? null : all.length ? (
				<NoneLeft space={space} where={where} />
			) : (
				<p className="space-nothing">{t("Nothing here yet.")}</p>
			)}
			{note}
			{add && may ? <AddLine {...props} /> : null}
		</>
	);
}

/** The line at the end for a new one. */
function AddLine({ el, query, text }: PartView<"List">) {
	const space = useSpace();
	const words = useFollow(space.words(el));
	const field = useRef<HTMLInputElement>(null);
	const kind = space.kind(space.view?.def.queries[query]?.from ?? null);
	const name = kind?.fields.find(({ id }) => id === text)?.name;
	if (!kind || name === undefined) return null;
	const value = words.typed(kind.id)[text];
	const wrong = [...Object.values(words.faults), words.said].filter(Boolean);
	const note = `${space.id}-${el}-note`;
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		// An empty line is nothing to add, and nothing to complain of.
		if (typeof value !== "string" || !value.trim()) return;
		await record(space, words, kind.id);
		// The next one can be typed at once.
		field.current?.focus();
	};
	return (
		<form
			className="space-add"
			noValidate
			onSubmit={(event) => void submit(event)}
			onKeyDown={(event) => {
				if (event.key === "Enter" && composingKey(event.nativeEvent))
					event.preventDefault();
			}}
		>
			<div>
				<TextField
					ref={field}
					name={text}
					value={typeof value === "string" ? value : ""}
					placeholder={name}
					aria-label={name}
					aria-invalid={wrong.length > 0 || undefined}
					aria-describedby={wrong.length ? note : undefined}
					readOnly={words.locked}
					autoComplete="off"
					onChange={(event) => words.write(kind.id, text, event.target.value)}
				/>
				<button
					type="submit"
					className="icon-button"
					aria-label={t("Add")}
					disabled={words.locked}
				>
					<Icon name="plus" />
				</button>
			</div>
			{wrong.length ? (
				<p id={note} className="space-said" role="alert">
					{wrong.join(" ")}
				</p>
			) : null}
			{words.doubt && !words.sending ? (
				<Doubt
					busy={words.busy}
					signedOut={words.signedOut}
					again={() => void record(space, words)}
					letGo={() => words.letGo()}
				/>
			) : null}
		</form>
	);
}
