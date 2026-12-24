import { useState } from "react";
import { valueText } from "../../../src/space/answers.ts";
import type { QueryRow } from "../../../src/space/types.ts";
import { Segmented } from "../../components/segmented.tsx";
import { translate as t } from "../../lib/messages.ts";
import type { OwnRow } from "../correction.ts";
import type { OpenSpace } from "../open-space.ts";
import { useSpace } from "../space-context.ts";
import { PartHead, time, unread, useShownRows } from "./bits.tsx";
import { RecordSheet } from "./record-sheet.tsx";
import type { PartView } from "./registry.tsx";

const kindOf = (space: OpenSpace, row: QueryRow) =>
	space.view?.def.kinds.find(({ id }) => id === row.kind);

export function TablePart(props: PartView<"Table">) {
	const { el, title, queries, columns, where } = props;
	const space = useSpace();
	const { missing, note } = unread(space, queries);
	const chosen = queries.find((query) => query === space.choice(el));
	const rows = useShownRows(
		space,
		rowsOf(space, chosen ? [chosen] : queries),
		where,
	);
	const all = rowsOf(space, queries);
	// The sheet keeps the record it was opened with while it closes, or while a new answer comes.
	const [opened, open] = useState<{ row: OwnRow; times: number }>();
	const [shown, show] = useState(false);
	const may = space.owner && !space.view?.archivedAt;
	const press =
		columns.find((column) => column === "text") ??
		columns.find((column) => column !== "when" && column !== "kind") ??
		columns[0];
	return (
		<>
			<PartHead title={title} />
			{queries.length > 1 ? (
				<Segmented
					legend={t("Which ones")}
					name={`${space.id}-${el}-which`}
					value={chosen ?? ""}
					options={[
						{ value: "", label: t("All") },
						...queries.map((query) => ({
							value: query,
							label: space.answers[query]?.name ?? query,
						})),
					]}
					onChange={(query) => space.choose(el, query)}
				/>
			) : null}
			{rows.length ? (
				<table
					className="space-table"
					data-wide={columns.length > 3 || undefined}
				>
					<thead>
						<tr>
							{columns.map((column) => (
								<th key={column} scope="col">
									{headOf(space, column, all)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => (
							<tr
								key={`${row.kind}-${row.id}`}
								data-new={space.newest === row.id || undefined}
							>
								{columns.map((column) => (
									<td
										key={column}
										data-column={column}
										data-whole={whole(space, row, column) || undefined}
									>
										{column === press &&
										may &&
										owned(row) &&
										kindOf(space, row) ? (
											<button
												type="button"
												aria-label={t("Change {text}, {when}", {
													text: row.text,
													when: row.when,
												})}
												onClick={() => {
													open((was) => ({
														row,
														times: (was?.times ?? 0) + 1,
													}));
													show(true);
												}}
											>
												{cellOf(space, row, column)}
											</button>
										) : (
											cellOf(space, row, column)
										)}
										{column === press && row.flag ? (
											<em>{kindOf(space, row)?.flag?.label}</em>
										) : null}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			) : missing ? null : (
				<p className="space-nothing">
					{all.length
						? t("Nothing matches.")
						: t("Nothing recorded yet. The first one will show here.")}
				</p>
			)}
			{note}
			{opened ? (
				<RecordSheet
					key={opened.times}
					row={opened.row}
					open={shown}
					close={() => show(false)}
				/>
			) : null}
		</>
	);
}

const owned = (row: QueryRow): row is OwnRow =>
	row.kind !== null && row.version !== null;

/** A cell that never wraps: a time, a number, or a value made of numbers alone. */
function whole(space: OpenSpace, row: QueryRow, column: string): boolean {
	if (column === "when") return true;
	const kind = kindOf(space, row);
	if (column === "text")
		return !kind?.fields.some(
			({ id, type }) => type !== "number" && kind.show.includes(`{${id}}`),
		);
	return kind?.fields.find(({ id }) => id === column)?.type === "number";
}

/** The rows of one query as it tells them; of several, the newest first and none twice. */
function rowsOf(space: OpenSpace, queries: readonly string[]): QueryRow[] {
	const lists = queries.map((query) => space.answers[query]?.rows ?? []);
	if (lists.length === 1) return lists[0] ?? [];
	const all = new Map(
		lists.flat().map((row) => [`${row.kind}-${row.id}`, row] as const),
	);
	return [...all.values()].sort((a, b) =>
		a.at < b.at ? 1 : a.at > b.at ? -1 : 0,
	);
}

function headOf(space: OpenSpace, column: string, rows: readonly QueryRow[]) {
	if (column === "when") return t("Time");
	if (column === "kind") return t("Kind");
	if (column === "text") {
		const kinds = new Set(rows.map(({ kind }) => kind));
		const [row] = rows;
		return (kinds.size === 1 && row && kindOf(space, row)?.name) || t("Value");
	}
	for (const kind of space.view?.def.kinds ?? [])
		for (const field of kind.fields)
			if (field.id === column && rows.some((row) => row.kind === kind.id))
				return field.name;
	return column;
}

function cellOf(space: OpenSpace, row: QueryRow, column: string) {
	if (column === "when" || column === "text") return row[column];
	const kind = kindOf(space, row);
	if (column === "kind") return kind?.name ?? "";
	const field = kind?.fields.find(({ id }) => id === column);
	const value = row.vals[column];
	// What was never written leaves its cell empty.
	if (value === undefined) return "";
	if (!field) return `${value}`;
	const text = valueText(field, value, { time });
	return field.unit ? `${text} ${field.unit}` : text;
}
