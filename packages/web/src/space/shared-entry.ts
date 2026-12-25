import { type NumberWords, recordText } from "./answers.ts";
import type { SpaceRecord } from "./api-types.ts";
import type { Id, Kind } from "./types.ts";

/** Re-read even a receipt through today's form. The values are the writer's own,
 * not what someone may have changed since, and a retired field stays out. */
export function sharedEntry(
	kinds: readonly Kind[],
	offers: ReadonlySet<Id>,
	flags: ReadonlySet<Id>,
) {
	const forms = new Map(
		kinds.filter((k) => offers.has(k.id)).map((k) => [k.id, k]),
	);
	return (
		{ id, kind, at, when, version, vals, flag }: SpaceRecord,
		words?: NumberWords,
	): SpaceRecord => {
		const form = forms.get(kind);
		const shown = Object.fromEntries(
			Object.entries(vals).filter(([id]) =>
				form?.fields.some((field) => field.id === id && !field.retired),
			),
		);
		return {
			id,
			kind,
			at,
			when,
			version,
			vals: shown,
			value: null,
			text: form ? recordText(form, shown, words) : "",
			...(flag && flags.has(kind) && { flag }),
		};
	};
}
