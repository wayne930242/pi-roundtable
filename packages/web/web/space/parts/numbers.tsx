import type { CSSProperties } from "react";
import type { Id } from "../../../src/space/types.ts";
import { translate as t } from "../../lib/messages.ts";
import { useSpace } from "../space-context.ts";
import { Figure, unread } from "./bits.tsx";
import { Dots, PressNote } from "./press-note.tsx";
import type { PartView } from "./registry.tsx";

/** Beyond so many characters four numbers do not stand in one row of a phone. */
const LONG = 8;

export function NumbersPart({
	el,
	lead,
	rest,
	refresh,
	press,
}: PartView<"Numbers">) {
	const space = useSpace();
	const { note } = unread(space, [lead, ...rest]);
	const first = space.answers[lead];
	const others = rest.flatMap((id) => {
		const answer = space.answers[id];
		return answer ? [{ id, answer }] : [];
	});
	return (
		<>
			{first ? (
				<div className="space-lead">
					<p>{first.name}</p>
					<strong>
						<Figure
							text={first.text}
							unit={first.value === null ? undefined : first.unit}
						/>
					</strong>
				</div>
			) : null}
			{others.length ? (
				<dl
					className="space-numbers"
					style={{ "--n": others.length } as CSSProperties}
					data-long={
						others.some(
							({ answer: { text, unit = "" } }) =>
								text.length + unit.length > LONG,
						) || undefined
					}
				>
					{others.map(({ id, answer: { name, text, unit, value } }) => (
						<div key={id}>
							<dt>{name}</dt>
							<dd>
								<Figure text={text} unit={value === null ? undefined : unit} />
							</dd>
						</div>
					))}
				</dl>
			) : null}
			{note}
			{refresh ? <Copy el={el} source={refresh} press={press} /> : null}
		</>
	);
}

/** How old the host's copy of a source is, and the way to fetch it again. */
function Copy({ el, source, press }: { el: Id; source: Id; press(): void }) {
	const space = useSpace();
	const copy = space.sources[source];
	const name = copy?.name ?? source;
	const state = space.presses.of(el);
	const busy = state?.is === "busy" || copy?.busy === true;
	const failed = !busy && copy?.failed === true;
	const off = Boolean(space.view?.archivedAt);
	return (
		<>
			<div
				className="space-copy"
				data-failed={failed || undefined}
				role={failed ? "alert" : "status"}
			>
				<span>{busy ? t("Asking {name} for numbers", { name }) : aged()}</span>
				{busy ? (
					<Dots />
				) : space.owner && state?.is !== "lost" ? (
					<button
						type="button"
						className="secondary"
						disabled={off}
						onClick={press}
					>
						{failed ? t("Try again") : t("Fetch again")}
					</button>
				) : null}
			</div>
			<PressNote el={el} />
		</>
	);

	function aged(): string {
		if (!copy?.at)
			return failed
				? t("{name} could not be reached.", { name })
				: t("Nothing from {name} yet", { name });
		const { when } = copy;
		return failed
			? t(
					"{name} could not be reached. These are still the numbers of {when}.",
					{ name, when },
				)
			: t("{name}: as of {when}", { name, when });
	}
}
