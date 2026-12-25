import { Children, type CSSProperties, type ReactNode } from "react";
import type { El, Id, SpaceDef } from "../../../../src/space/types.ts";
import { translate as t } from "../../../lib/messages.ts";
import { useSpace } from "../../space-context.ts";
import { PartHead, unread, useShownRows } from "../bits.tsx";
import type { PartView } from "../registry.tsx";
import { childrenOf, elOf, isField } from "./lookup.ts";
import { NoneLeft, RowCount } from "./narrowed.tsx";

/** The parts that hold others, below each other, beside each other or in columns; or once for each row of a query. */

const holds = ({ type }: El) =>
	type === "Stack" || type === "Section" || type === "Grid";

/** Of parts beside each other, the one that takes the room the others leave: one that holds more, else the first words. */
function widest(cells: readonly El[]): number {
	const holder = cells.findIndex(holds);
	if (holder >= 0) return holder;
	return cells.findIndex(({ type }) => type === "Text");
}

/** The columns of the lines of a repeated part, so that the same thing stands in one place in every line. */
function columnsOf(def: SpaceDef | undefined, el: Id): string | undefined {
	const [line, more] = childrenOf(def, el);
	const id = elOf(def, el)?.children?.[0];
	if (!id || more || line?.type !== "Stack" || line.props.dir !== "across")
		return undefined;
	const cells = childrenOf(def, id);
	const wide = widest(cells);
	return cells
		.map((_, at) => (at === wide ? "minmax(40%, 1fr)" : "auto"))
		.join(" ");
}

function Held({
	el,
	title,
	dir = "down",
	cols,
	children,
}: {
	el: Id;
	title?: string;
	dir?: "down" | "across" | "grid";
	cols?: number;
	children: ReactNode;
}) {
	const space = useSpace();
	const def = space.view?.def;
	const repeat = elOf(def, el)?.repeat;
	const inside = childrenOf(def, el);
	const all = (repeat && space.answers[repeat.query]?.rows) || [];
	const rows = useShownRows(space, all, repeat?.where);
	const lines = repeat && dir === "down" ? columnsOf(def, el) : undefined;
	const wide = dir === "across" ? widest(inside) : -1;
	const body = (
		<div
			className="space-held"
			data-dir={dir}
			data-fields={(inside.length > 0 && inside.every(isField)) || undefined}
			data-lines={
				(repeat && dir === "down" && inside.length === 1) || undefined
			}
			data-cols={lines ? "" : undefined}
			style={{ "--n": cols, "--cols": lines } as CSSProperties}
		>
			{dir === "across" && !repeat
				? Children.map(children, (child, at) => (
						// A cell stays where its part is not shown, so the others keep their columns.
						<div className="space-cell" data-wide={at === wide || undefined}>
							{child}
						</div>
					))
				: children}
		</div>
	);
	if (!repeat)
		return (
			<>
				<PartHead title={title} />
				{body}
			</>
		);
	const { where, query } = repeat;
	const { missing, note } = unread(space, [query]);
	return (
		<>
			<PartHead title={title} />
			<RowCount space={space} where={where} rows={rows} all={all} always />
			{rows.length ? (
				body
			) : missing ? null : all.length ? (
				<NoneLeft space={space} where={where} />
			) : (
				<p className="space-nothing">{t("Nothing here yet.")}</p>
			)}
			{note}
		</>
	);
}

export const StackPart = ({ el, dir, children }: PartView<"Stack">) => (
	<Held el={el} dir={dir === "across" ? "across" : "down"}>
		{children}
	</Held>
);
export const GridPart = ({ el, cols, children }: PartView<"Grid">) => (
	<Held el={el} dir="grid" cols={cols}>
		{children}
	</Held>
);
export const SectionPart = ({ el, title, children }: PartView<"Section">) => (
	<Held el={el} title={title}>
		{children}
	</Held>
);
