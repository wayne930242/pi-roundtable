import type { CSSProperties } from "react";
import type { Id } from "../../../src/space/types.ts";
import { translate as t } from "../../lib/messages.ts";
import { canPress } from "../press.ts";
import { useSpace } from "../space-context.ts";
import { Figure, unread } from "./bits.tsx";
import type { PartView } from "./registry.tsx";

/** Beyond so many characters four numbers do not stand in one row of a phone. */
const LONG = 8;

export function NumbersPart({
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
			{refresh ? <Copy source={refresh} press={press} /> : null}
		</>
	);
}

/** How old the host's copy of a source is, and the way to fetch it again. */
function Copy({ source, press }: { source: Id; press(): void }) {
	const space = useSpace();
	const copy = space.sources[source];
	const name = copy?.name ?? source;
	return (
		<div className="space-copy">
			<span>
				{copy?.at
					? t("{name}: as of {when}", { name, when: copy.when })
					: t("Nothing from {name} yet", { name })}
			</span>
			{space.owner ? (
				<button
					type="button"
					className="secondary"
					disabled={!canPress("refresh")}
					onClick={press}
				>
					{t("Fetch again")}
				</button>
			) : null}
		</div>
	);
}
