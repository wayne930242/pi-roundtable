import type { CSSProperties } from "react";
import { dayOf, whenOf } from "../../../src/space/clock.ts";
import type { Id } from "../../../src/space/types.ts";
import { useConfig } from "../../lib/config.ts";
import { today } from "../../lib/format.ts";
import { translate as t } from "../../lib/messages.ts";
import { useSpace } from "../space-context.ts";
import { Figure, unread } from "./bits.tsx";
import { PressNote } from "./press-note.tsx";
import type { PartView } from "./registry.tsx";
import { CopyLine } from "./source-copy.tsx";

/** Beyond so many characters four numbers do not stand in one row of a phone. */
const LONG = 8;

export function NumbersPart({ el, lead, rest, refresh }: PartView<"Numbers">) {
	const space = useSpace();
	const { timeZone } = useConfig();
	const { note } = unread(space, [lead, ...rest]);
	/** The day of a last number that is not of today: it may be the newest there is, or not. */
	const dayTold = (id: Id) => {
		const at = space.answers[id]?.at;
		const query = space.view?.def.queries[id];
		if (!at || (!query?.daily && query?.pick !== "last")) return null;
		const day = dayOf(at, timeZone);
		return day === today(timeZone) ? null : whenOf(day, timeZone);
	};
	const leadDay = dayTold(lead);
	const first = space.answers[lead];
	const others = rest.flatMap((id) => {
		const answer = space.answers[id];
		return answer ? [{ id, answer, day: dayTold(id) }] : [];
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
					{leadDay ? <p className="space-when">{leadDay}</p> : null}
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
					{others.map(({ id, day, answer: { name, text, unit, value } }) => (
						<div key={id}>
							<dt>{name}</dt>
							<dd>
								<Figure text={text} unit={value === null ? undefined : unit} />
							</dd>
							{day ? <dd className="space-when">{day}</dd> : null}
						</div>
					))}
				</dl>
			) : null}
			{note}
			{refresh ? <Copy el={el} source={refresh} /> : null}
		</>
	);
}

/** How old the numbers of a source are, and the way to fetch them again. */
function Copy({ el, source }: { el: Id; source: Id }) {
	const space = useSpace();
	if (!space.owner) return <CopyLine source={source} />;
	const state = space.presses.of(el);
	return (
		<>
			<CopyLine source={source} busy={state?.is === "busy"}>
				{space.owner && state?.is !== "lost" ? (
					<button
						type="button"
						className="secondary"
						disabled={Boolean(space.view?.archivedAt)}
						onClick={() => void space.presses.press(el)}
					>
						{space.sources[source]?.failed ? t("Try again") : t("Fetch again")}
					</button>
				) : null}
			</CopyLine>
			<PressNote el={el} />
		</>
	);
}
