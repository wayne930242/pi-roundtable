import type { MouseEvent } from "react";
import type { QueryRow, Where } from "../../../../src/space/types.ts";
import { plural, translate as t } from "../../../lib/messages.ts";
import type { OpenSpace } from "../../open-space.ts";

/** Whether anything he typed or chose leaves rows out, or could: the same values that `filter.ts` passes over do not count. */
export const narrows = (
	space: OpenSpace,
	where: readonly Where[] | undefined,
): boolean =>
	(where ?? []).some(({ at, any }) => {
		const chosen = space.store.get(at);
		return (
			chosen !== undefined &&
			chosen !== any &&
			!(typeof chosen === "string" && !chosen.trim())
		);
	});

/** How many rows a filtered part shows, also for whoever only hears it. `always`: before anything is filtered as well. */
export function RowCount({
	space,
	where,
	rows,
	all,
	always = false,
}: {
	space: OpenSpace;
	where: readonly Where[] | undefined;
	rows: readonly QueryRow[];
	all: readonly QueryRow[];
	always?: boolean;
}) {
	if (!where) return null;
	const count = all.length;
	return (
		<p className="space-read space-count" role="status">
			{narrows(space, where) && count
				? t("{shown} of {count} shown", { shown: rows.length, count })
				: always && count
					? plural(count, "{count} entry", "{count} entries")
					: null}
		</p>
	);
}

/** Nothing is left of the rows: says so, and takes away what he typed and chose here. */
export function NoneLeft({
	space,
	where,
}: {
	space: OpenSpace;
	where: readonly Where[] | undefined;
}) {
	const clear = (event: MouseEvent<HTMLElement>) => {
		// The button goes with its press, so the focus stands at the part it was in.
		const part = event.currentTarget.closest<HTMLElement>(".space-part");
		if (part) {
			part.tabIndex = -1;
			part.focus({ preventScroll: true });
		}
		space.store.update(
			Object.fromEntries((where ?? []).map(({ at }) => [at, undefined])),
		);
	};
	return (
		<>
			<p className="space-nothing">{t("Nothing matches.")}</p>
			{narrows(space, where) ? (
				<button type="button" className="secondary" onClick={clear}>
					{t("Clear the filters")}
				</button>
			) : null}
		</>
	);
}
