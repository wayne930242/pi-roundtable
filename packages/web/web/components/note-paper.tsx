import type { ReactNode } from "react";
import type { PreviewRow } from "../../src/pocket/preview.ts";
import { translate as t } from "../lib/messages.ts";
import type { Spot } from "../lib/note-desk.ts";
import { MOST, type Pair, type PaperRow } from "../lib/note-rows.ts";
import { changeParts } from "../lib/pocket-diff.ts";
import { moveCaret } from "../lib/pocket-merge.ts";
import { blocksOf, itemLead } from "../lib/pocket-text.ts";
import { Icon } from "./icons.tsx";

// What stands on the paper of a card: some rows of the note, or what a knight changed of it.

const Box = ({ done }: { done: boolean }) => (
	<i className="note-box" data-done={done || undefined} aria-hidden="true">
		{done ? <Icon name="check" size={12} strokeWidth={2.6} /> : null}
	</i>
);
const more = (key: string, count: number) =>
	count > 0 ? (
		<p className="pocket-faint">
			{key === "above"
				? t("{count} lines above", { count })
				: t("{count} more lines", { count })}
		</p>
	) : null;

/** The rows from `start` on; a box is ticked where it stands. */
export function Rows({
	rows,
	start,
	tick,
}: {
	rows: readonly PaperRow[];
	start: number;
	/** None on a note that is put away. */
	tick: ((line: number) => void) | undefined;
}) {
	const shown = rows.slice(start, start + MOST);
	return (
		<>
			{more("above", start)}
			{shown.map(({ line, row, ticks }) => (
				<Row
					key={line}
					line={line}
					row={row}
					tick={ticks && tick ? () => tick(line) : undefined}
				/>
			))}
			{more("below", rows.length - start - shown.length)}
		</>
	);
}

function Row({
	line,
	row,
	tick,
}: {
	line: number;
	row: PreviewRow;
	tick: (() => void) | undefined;
}): ReactNode {
	if (row.kind === "block")
		return (
			<p className="pocket-faint">
				<Icon name="overview" size={14} />
				{t("Drawing or code")}
			</p>
		);
	if (row.kind === "text") return <p data-line={line}>{row.text}</p>;
	const inside = (
		<>
			<Box done={row.done} />
			<span>{row.text}</span>
		</>
	);
	return tick ? (
		// biome-ignore lint/a11y/useSemanticElements: the box with its words is one target, drawn like the wall's
		<button
			type="button"
			role="checkbox"
			className="note-tick"
			aria-checked={row.done}
			data-done={row.done || undefined}
			onClick={tick}
		>
			{inside}
		</button>
	) : (
		<p className="note-tick" data-done={row.done || undefined}>
			{inside}
		</p>
	);
}

const item = (line = "") => {
	const [block] = blocksOf(line);
	return block?.kind === "check" ? block : undefined;
};

/** A paragraph as it was and as it became, in one. */
function Change({ pair: [from = "", to = ""] }: { pair: Pair }) {
	const [was, is] = [item(from), item(to)];
	// The box is drawn only where it is what changed: the words then read the same.
	const boxed = was && is && was.done !== is.done ? is : undefined;
	const words = (line: string) =>
		item(line) ? line.slice(itemLead(line).length) : line;
	return (
		<p className="note-change pocket-change">
			{boxed ? <Box done={boxed.done} /> : null}
			{changeParts(words(from), words(to)).map(({ kind, text }, at) =>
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
	);
}
export const Changes = ({ pairs }: { pairs: readonly Pair[] }) =>
	pairs.map((pair, at) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: what an act changed never changes
		<Change key={at} pair={pair} />
	));

/** How many characters of its row stand before a point of the page. */
function offsetAt(x: number, y: number): number | undefined {
	const page: {
		caretPositionFromPoint?(x: number, y: number): { offset: number } | null;
		caretRangeFromPoint?(x: number, y: number): Range | null;
	} = document;
	return (
		page.caretPositionFromPoint?.(x, y)?.offset ??
		page.caretRangeFromPoint?.(x, y)?.startOffset
	);
}

/** Where in the note the paper was pressed: its words there, which the card may show without their marks. */
export function spotOf(
	{
		target,
		clientX,
		clientY,
	}: Pick<MouseEvent, "target" | "clientX" | "clientY">,
	{ title, body }: { title: string; body: string },
): Spot | undefined {
	if (!(target instanceof Element)) return undefined;
	const at = offsetAt(clientX, clientY);
	if (target.closest("h3")) return { title: at ?? title.length };
	const row = target.closest<HTMLElement>("[data-line]");
	if (!row) return undefined;
	const line = Number(row.dataset.line);
	const raw = body.split("\n")[line] ?? "";
	const shown = row.textContent;
	return { line, column: moveCaret(shown, raw, at ?? shown.length) };
}
