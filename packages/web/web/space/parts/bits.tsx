import { type ReactNode, useSyncExternalStore } from "react";
import { rowsShown } from "../../../src/space/filter.ts";
import type { Id, QueryRow, Where } from "../../../src/space/types.ts";
import { translate as t } from "../../lib/messages.ts";
import type { OpenSpace } from "../open-space.ts";

/** The head of a part: its title, and what stands beside it. */
export function PartHead({
	title,
	children,
}: {
	title?: string | undefined;
	children?: ReactNode;
}) {
	if (!title && !children) return null;
	return (
		<header className="space-part-head">
			{title ? <h2>{title}</h2> : null}
			{children}
		</header>
	);
}

/** A number as the host wrote it: its digits large, and what stands between them, or after them, small. */
export function Figure({
	text,
	unit,
}: {
	text: string;
	unit?: string | undefined;
}) {
	const pieces = text.split(/([^\d.,:/\-+—\s]+)/);
	// A word alone, such as a book's title, is no number with a unit.
	if (!/\d/.test(text)) return text;
	return (
		<>
			{pieces.map((piece, index) =>
				// biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text keep their places
				index % 2 ? <small key={index}>{piece}</small> : piece,
			)}
			{unit ? <small> {unit}</small> : null}
		</>
	);
}

/** Which of these queries have no answer at all, and which only an old one. */
export function unread(space: OpenSpace, queries: readonly Id[]) {
	const missing = queries.some((query) => !space.answers[query]);
	return {
		missing,
		note:
			missing || queries.some((query) => space.failed.has(query)) ? (
				<Unread space={space} missing={missing} />
			) : null,
	};
}
const Unread = ({ space, missing }: { space: OpenSpace; missing: boolean }) => (
	<div className="space-unread" role="status">
		<p>
			{missing
				? t("This part could not be read.")
				: t("The newest numbers could not be read.")}
		</p>
		<button
			type="button"
			className="secondary"
			onClick={() => void space.load()}
		>
			{t("Try again")}
		</button>
	</div>
);

/** Hours and minutes in the page's language, as the host writes them. */
export const time = (hours: number, minutes: number): string =>
	[
		hours && t("{count} h", { count: hours }),
		(minutes || !hours) && t("{count} min", { count: minutes }),
	]
		.filter(Boolean)
		.join(" ");

/** Of these rows, those left by what he typed or chose on the page. */
export function useShownRows(
	space: OpenSpace,
	rows: readonly QueryRow[],
	where: readonly Where[] | undefined,
): QueryRow[] {
	const { store } = space;
	const ui = useSyncExternalStore(
		store.subscribe,
		() => store.ui,
		() => store.ui,
	);
	return rowsShown(rows, where, ui);
}
