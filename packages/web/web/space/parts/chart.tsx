import { type CSSProperties, type PointerEvent, useState } from "react";
import { sourceOf } from "../../../src/space/rules/queries.ts";
import type { Kind, QueryAnswer } from "../../../src/space/types.ts";
import { Segmented } from "../../components/segmented.tsx";
import { useConfig } from "../../lib/config.ts";
import { today } from "../../lib/format.ts";
import { locale, plural, translate as t } from "../../lib/messages.ts";
import { useSpace } from "../space-context.ts";
import { PartHead, time, unread } from "./bits.tsx";
import {
	axisText,
	type Days,
	labelsOf,
	type Scale,
	scaleOf,
	whenTold,
} from "./chart-scale.ts";
import type { PartView } from "./registry.tsx";
import { partial } from "./source-copy.tsx";

const daysIn = (zone: string): Days => ({
	zone,
	today: today(zone),
	todayName: t("Today"),
	weekday: (day) =>
		new Intl.DateTimeFormat(locale(), {
			weekday: "short",
			timeZone: "UTC",
		}).format(new Date(`${day}T00:00:00Z`)),
});

const percent = (share: number) => `${(share * 100).toFixed(2)}%`;

export function ChartPart(props: PartView<"Chart">) {
	const { el, title, form, query, ranges, goal, limit } = props;
	const space = useSpace();
	const answer = space.answerFor(el, query);
	const { missing, note } = unread(space, [query]);
	const own = space.view?.def.queries[query];
	const kind = space.view?.def.kinds.find((one) => one.id === own?.from);
	const scale =
		answer && scaleOf({ form, goal, limit }, answer, kind, !!own?.daily);
	const told = daysIn(useConfig().timeZone);
	// The row he looks at, and not its place: another range has the same day elsewhere, or not at all.
	const [looked, look] = useState<string>();
	const points = scale?.points ?? [];
	const found = points.findIndex(({ row }) => row.id === looked);
	const at = found < 0 ? points.length - 1 : found;
	const days = space.ranges.chosen(el) ?? own?.days;
	return (
		<>
			<PartHead title={title}>
				{answer && scale ? (
					<Read answer={answer} scale={scale} at={at} days={told} />
				) : null}
			</PartHead>
			{ranges ? (
				<Segmented
					legend={t("How many days")}
					name={`${space.id}-${el}-days`}
					value={days === undefined ? undefined : `${days}`}
					options={ranges.map((one) => ({
						value: `${one}`,
						label: plural(one, "{count} day", "{count} days"),
					}))}
					onChange={(value) => void space.look(el, query, Number(value))}
				/>
			) : null}
			{answer && scale ? (
				<Plot
					{...props}
					answer={answer}
					scale={scale}
					kind={kind}
					at={at}
					looking={found >= 0}
					look={(index) =>
						look(index === undefined ? undefined : points[index]?.row.id)
					}
					days={told}
					waits={space.ranges.waits(el)}
				/>
			) : missing ? null : (
				<p className="space-plot-none">
					{emptyChart(space, sourceOf(own?.from ?? "")?.source)}
				</p>
			)}
			{note}
		</>
	);
}

function emptyChart(space: ReturnType<typeof useSpace>, source?: string) {
	if (!source)
		return t("Nothing recorded yet. The chart starts with the first one.");
	const copy = space.sources[source];
	if (!space.owner || !copy) return t("No numbers yet");
	const { name } = copy;
	if (copy.busy) return t("Asking {name} for numbers", { name });
	if (copy.failed) return t("{name} could not be reached.", { name });
	if (partial(space, source, "filling"))
		return t("Asking {name} for numbers", { name });
	return t("Nothing from {name} yet", { name });
}

/** From so many points on, the ring around a marked one would cover its neighbours on a phone. */
const CLOSE = 18;

/** What the chart says at the day looked at: the newest unless he points at another. */
function told(
	{ unit }: QueryAnswer,
	{ points }: Scale,
	at: number,
	days: Days,
) {
	const point = points[at];
	const value = point
		? `${point.row.text}${unit && point.values.length ? ` ${unit}` : ""}`
		: "";
	return { when: point ? whenTold(point.row, days) : "", value, point };
}
function Read({
	answer,
	scale,
	at,
	days,
}: {
	answer: QueryAnswer;
	scale: Scale;
	at: number;
	days: Days;
}) {
	const { when, value } = told(answer, scale, at, days);
	return (
		<p className="space-read">
			{when} <b>{value}</b>
		</p>
	);
}

interface PlotProps extends PartView<"Chart"> {
	answer: QueryAnswer;
	scale: Scale;
	kind: Kind | undefined;
	at: number;
	/** He points at a day, or has gone to one with the keys. */
	looking: boolean;
	look(at: number | undefined): void;
	days: Days;
	/** What he chose is still on its way. */
	waits: boolean;
}

function Plot(props: PlotProps) {
	const { title, form, answer, scale, goal, limit, at, looking, look, days } =
		props;
	const { points } = scale;
	const { when, value, point } = told(answer, scale, at, days);
	const over = point?.over.some(Boolean);
	const toPointer = (event: PointerEvent<HTMLElement>) => {
		const box = event.currentTarget.getBoundingClientRect();
		const share = (event.clientX - box.x) / (box.width || 1);
		look(
			Math.max(
				0,
				Math.min(points.length - 1, Math.floor(share * points.length)),
			),
		);
	};
	const state = point?.reached
		? t("goal reached")
		: over
			? t("over the limit")
			: undefined;
	return (
		<>
			<div
				className="space-plot"
				data-form={form}
				data-close={points.length > CLOSE || undefined}
				style={{ "--n": points.length } as CSSProperties}
				data-swipe-ignore=""
				aria-busy={props.waits || undefined}
			>
				<div
					className="space-area"
					role="slider"
					tabIndex={0}
					aria-label={title ?? answer.name}
					aria-valuemin={1}
					aria-valuemax={points.length}
					aria-valuenow={at + 1}
					aria-valuetext={[`${when} ${value}`, state]
						.filter(Boolean)
						.join(", ")}
					onPointerDown={toPointer}
					onPointerMove={toPointer}
					onPointerLeave={(event) => {
						// A finger that lifts leaves its day in view, to be read; a tap elsewhere ends it.
						if (event.pointerType === "mouse") look(undefined);
					}}
					onBlur={() => look(undefined)}
					onKeyDown={(event) => {
						const next = {
							ArrowLeft: at - 1,
							ArrowDown: at - 1,
							ArrowRight: at + 1,
							ArrowUp: at + 1,
							Home: 0,
							End: points.length - 1,
						}[event.key];
						if (next === undefined) return;
						event.preventDefault();
						look(Math.max(0, Math.min(points.length - 1, next)));
					}}
				>
					{form === "bars" ? (
						<Bars scale={scale} at={looking ? at : undefined} />
					) : (
						<Lines scale={scale} />
					)}
					{looking && point && form !== "bars" ? (
						<span className="space-cursor" style={{ left: percent(point.x) }} />
					) : null}
				</div>
				{guides(props).map((line, index) => (
					<span
						// biome-ignore lint/suspicious/noArrayIndexKey: a line is its place in the list
						key={index}
						className="space-guide"
						data-soft={line.soft || undefined}
						style={{ bottom: percent(scale.y(line.value)) }}
					>
						<span>{axisText(line.value, answer, time)}</span>
					</span>
				))}
			</div>
			<p className="space-days" data-each={points.length <= 7 || undefined}>
				{labelsOf(points, days).map((label, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: two records can be of one day
					<span key={index}>{label}</span>
				))}
			</p>
			<Key
				goal={goal}
				limit={limit}
				answer={answer}
				kind={props.kind}
				form={form}
			/>
		</>
	);
}

/** The lines across: the goal or the limits, else the lowest and the highest of a line's own numbers. */
function guides({ form, goal, limit, scale }: PlotProps) {
	if (goal !== undefined) return [{ value: goal, soft: false }];
	if (limit?.length) return limit.map((value) => ({ value, soft: false }));
	const all = scale.points.flatMap(({ values }) => values);
	const ends =
		form === "bars" ? [Math.max(...all)] : [Math.max(...all), Math.min(...all)];
	return [...new Set(ends)].map((value) => ({ value, soft: true }));
}

const Bars = ({
	scale: { points, y },
	at,
}: {
	scale: Scale;
	at: number | undefined;
}) => (
	<div
		className="space-bars"
		style={
			{
				"--gap":
					points.length <= 7
						? "6%"
						: points.length <= 14
							? "2.4%"
							: points.length <= 30
								? "0.9%"
								: "0.2%",
			} as CSSProperties
		}
	>
		{points.map(({ row, values: [value], reached }, index) => (
			<i
				key={row.id}
				data-short={reached === false || undefined}
				data-at={at === undefined ? undefined : at === index ? "on" : "off"}
				style={{
					height: value === undefined ? 0 : percent(Math.max(0, y(value))),
				}}
			/>
		))}
	</div>
);

function Lines({ scale: { points, y } }: { scale: Scale }) {
	// Never join across a day with no reading, or draw it as zero.
	const runs: (typeof points)[] = [];
	for (const [index, point] of points.entries()) {
		if (!point.values.length) continue;
		if (!points[index - 1]?.values.length) runs.push([]);
		runs.at(-1)?.push(point);
	}
	return (
		<>
			<svg
				viewBox="0 0 100 100"
				preserveAspectRatio="none"
				aria-hidden="true"
				focusable="false"
			>
				{runs.map((run) => (
					<g key={run[0]?.row.id}>
						{run[0]?.values.map((_, line) => (
							<polyline
								key={line === 0 ? "first" : "second"}
								points={run
									.map(
										({ x, values }) =>
											`${(x * 100).toFixed(2)},${((1 - y(values[line] ?? 0)) * 100).toFixed(2)}`,
									)
									.join(" ")}
							/>
						))}
					</g>
				))}
			</svg>
			{points.flatMap(({ row, x, values, over }) =>
				values.map((value, line) => (
					<i
						key={`${row.id}-${line === 0 ? "a" : "b"}`}
						className="space-dot"
						data-over={over[line] || undefined}
						style={{ left: percent(x), bottom: percent(y(value)) }}
					/>
				)),
			)}
		</>
	);
}

/** What the marks of a chart mean, in words. */
function Key({
	goal,
	limit,
	answer,
	kind,
	form,
}: Pick<PlotProps, "goal" | "limit" | "answer" | "kind" | "form">) {
	if (goal !== undefined)
		return (
			<p className="space-key">
				<i data-mark="reached" />
				{t("{goal} or more", { goal: axisText(goal, answer, time) })}
			</p>
		);
	const names =
		form === "pair"
			? (kind?.fields ?? [])
					.filter(({ type, retired }) => type === "number" && !retired)
					.slice(0, 2)
			: [];
	if (!limit?.length && !names.length) return null;
	return (
		<p className="space-key">
			{names.map(({ id, name }, index) => (
				<span key={id}>
					<i data-mark={index ? "second" : "first"} />
					{name}
				</span>
			))}
			{limit?.length ? (
				<span>
					<i data-mark="over" />
					{t("over {limit}", {
						limit: limit.map((one) => axisText(one, answer, time)).join("/"),
					})}
				</span>
			) : null}
		</p>
	);
}
