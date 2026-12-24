import { type ReactNode, useSyncExternalStore } from "react";
import { valueText } from "../../../src/space/answers.ts";
import { rowsShown } from "../../../src/space/filter.ts";
import type {
	Field,
	Id,
	Literal,
	QueryRow,
	Where,
} from "../../../src/space/types.ts";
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

/** A field's value as a page tells it, with its unit; nothing for what was never written. */
export function toldValue(field: Field, value: Literal | undefined): string {
	if (value === undefined) return "";
	const text = valueText(field, value, { time });
	return field.unit ? `${text} ${field.unit}` : text;
}

/** A number as the host wrote it: its digits large, and what stands between them, or after them, small. */
export function Figure({
	text,
	unit,
}: {
	text: string;
	unit?: string | undefined;
}) {
	// A word alone, such as a book's title, is no number with a unit.
	if (!/\d/.test(text)) return text;
	// The spaces go with the small words: at the size of the digits they would be far too wide.
	const pieces = text.split(/(\s*[^\d.,:/\-+—\s]+\s*)/);
	return (
		<>
			{pieces.map((piece, index) =>
				// biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text keep their places
				index % 2 ? <Small key={index} text={piece} /> : piece,
			)}
			{unit ? <Small text={` ${unit}`} /> : null}
		</>
	);
}

/** A small word with its spaces, which are kept as text and drawn narrow. */
const Small = ({ text }: { text: string }) => (
	<small>
		{text.startsWith(" ") ? <i> </i> : null}
		{text.trim()}
		{text.endsWith(" ") ? <i> </i> : null}
	</small>
);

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
