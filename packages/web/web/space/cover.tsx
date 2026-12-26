import type { SpaceCard, SpaceCover, SpaceView } from "../../src/api-types.ts";
import { entryKinds } from "../../src/space/parts.ts";
import { plural, translate as t } from "../lib/messages.ts";

const LINE = {
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 2,
	strokeLinecap: "round",
} as const;
const WIDTHS = [70, 86, 58, 74];

function Bars({ bars }: { bars: readonly number[] }) {
	const least = Math.min(...bars);
	const range = Math.max(...bars) - least || 1;
	return bars.map((value, index) => {
		const height = 14 + ((value - least) / range) * 62;
		return (
			<rect
				// biome-ignore lint/suspicious/noArrayIndexKey: a bar is its place and nothing else
				key={index}
				x={index * 17.5}
				y={80 - height}
				width={11}
				height={height}
				rx={2}
				fill="currentColor"
				opacity={index === bars.length - 1 ? 1 : 0.6}
			/>
		);
	});
}
export const Ticks = ({ ticks }: { ticks: readonly boolean[] }) =>
	ticks.map((ticked, row) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: a line is its place and nothing else
		<svg key={row} y={row * 21} overflow="visible" aria-hidden="true">
			<rect x={1} y={1} width={13} height={13} rx={3} {...LINE} />
			{ticked ? <path d="M4 8l3 3 5-7" {...LINE} /> : null}
			<path d={`M24 8h${WIDTHS[row]}`} {...LINE} opacity={ticked ? 0.4 : 0.9} />
		</svg>
	));

function told({ lead, list }: SpaceCover): string | undefined {
	if (lead?.when) return `${lead.name} ${lead.text}${lead.unit ?? ""}`;
	if (list?.ticks.length)
		return plural(list.left, "{count} left", "{count} left");
	return lead ? t("Nothing recorded yet") : undefined;
}

/** A Space as a book bound in cloth: its own numbers on the cover. */
export function Cover({ card: { name, cover, cloth } }: { card: SpaceCard }) {
	const said = cover && told(cover);
	const list = cover?.list;
	return (
		<span className="space-cloth" data-cloth={cloth}>
			<b>{name}</b>
			{said ? <small>{said}</small> : null}
			{cover && (cover.bars.length || cover.list) ? (
				<svg viewBox="0 0 120 80" aria-hidden="true" focusable="false">
					{cover.bars.length ? (
						<Bars bars={cover.bars} />
					) : list?.total ? (
						<g {...LINE}>
							<path d="M10 74a50 50 0 0 1 100 0" opacity={0.35} />
							<path
								d="M10 74a50 50 0 0 1 100 0"
								pathLength={100}
								strokeDasharray={`${(100 * (list.total - list.left)) / list.total} 200`}
								strokeWidth={5}
							/>
						</g>
					) : (
						<Ticks ticks={cover.list?.ticks ?? []} />
					)}
				</svg>
			) : null}
		</span>
	);
}

/** Who can see a Space, in words. */
export function seenBy({
	by,
	people,
}: Pick<SpaceCard, "by" | "people">): string {
	if (by) return t("Shared by {name}", { name: by });
	const [one] = people;
	if (one === undefined) return t("Only you see it");
	return people.length === 1
		? t("You and {name} see it", { name: one })
		: t("You and {count} others see it", { count: people.length });
}

/** Whose it is, and that he can add to it where a page has a form for that. */
export const sharedBy = ({ def }: SpaceView, name: string): string =>
	def.pages.some((page) => entryKinds(page).length)
		? t("Shared by {name}. You can add an entry.", { name })
		: t("Shared by {name}", { name });
