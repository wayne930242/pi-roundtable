import { LIMITS } from "../limits.ts";
import { partsOf } from "../parts.ts";
import { sourceOf } from "../rules/queries.ts";
import { type Sent, sentBy } from "../sent.ts";
import { sharedView } from "../shared-view.ts";
import type { Id, Kind, Query, SourceInfo, SpaceDef } from "../types.ts";
import { same } from "./fitness.ts";
import { fill, listed, type Say } from "./say.ts";
import type { World } from "./world.ts";

type Sources = Readonly<Record<Id, SourceInfo>>;
const filters = (q: Query) => [q.all ?? [], q.any ?? [], q.onDays];
const limit = (q: Query) => q.limit ?? LIMITS.rows;
const dayCount = (q: Query) => Math.min(q.days ?? LIMITS.days, limit(q));

/** Filtering before a limit can bring older rows into view. A different filter,
 * even a stricter one, is not enough to prove that no more will be sent. */
function covers(a: Query, b: Query) {
	if (a.from !== b.from || !same(filters(a), filters(b))) return false;
	// An ordinary row cap can hide a contributor to a daily value. Even zero
	// versus missing can reveal a match before the displayed window.
	if (a.daily || b.daily)
		return a.daily === b.daily && a.of === b.of && dayCount(a) >= dayCount(b);
	// A different time span computes another answer, even when shorter. For
	// last, the newest of the same rows suffices, subject to the field check.
	if (b.pick !== "rows")
		return (
			a.days === b.days &&
			(a.pick === b.pick || (a.pick === "rows" && b.pick === "last"))
		);
	// SQL selects newest first, *then* rowsAnswer may reverse them. Both
	// windows must end today: future records can fill an undated limit.
	return (
		a.pick === "rows" &&
		limit(a) >= limit(b) &&
		(a.days === b.days ||
			(a.days !== undefined && b.days !== undefined && a.days > b.days))
	);
}

function renamed(before: string | undefined, now: string, say: Say) {
	return before && before !== now
		? fill(say("{before} (now {name})"), { before, name: now })
		: now;
}

function origin(
	def: SpaceDef,
	from: Id,
	sources: Sources,
	say: Say,
	live?: SpaceDef,
) {
	const ref = sourceOf(from);
	if (ref) {
		const source = sources[ref.source];
		return `${source?.name ?? ref.source} · ${source?.series[ref.series]?.name ?? ref.series}`;
	}
	return renamed(
		live?.kinds.find((k) => k.id === from)?.name,
		def.kinds.find((k) => k.id === from)?.name ?? from,
		say,
	);
}

function fieldsOf(
	kind: Kind | undefined,
	old: Kind | undefined,
	ids: Id[],
	say: Say,
	omit?: string,
) {
	if (!kind) return "";
	return listed(
		[...new Set(ids)]
			.map((id) =>
				renamed(
					old?.fields.find((f) => f.id === id)?.name,
					kind.fields.find((f) => f.id === id)?.name ?? id,
					say,
				),
			)
			.filter((label) => label !== omit),
		say,
	);
}

function measure(q: Query, say: Say): string {
	switch (q.daily) {
		case "sum":
			return say("daily sum");
		case "avg":
			return say("daily average");
		case "count":
			return say("daily count");
		case "last":
			return say("last value each day");
		case "min":
			return say("daily minimum");
		case "max":
			return say("daily maximum");
	}
	switch (q.pick) {
		case "count":
			return say("count");
		case "sum":
			return say("sum");
		case "avg":
			return say("average");
		case "min":
			return say("minimum");
		case "max":
			return say("maximum");
		case "last":
			return say("latest record");
		case "rows":
			return "";
	}
}

/** Two fields can share one heading only when every qualification applies to both. */
function sameReading(a: Query, b: Query): boolean {
	return (
		a.pick === b.pick &&
		a.daily === b.daily &&
		a.days === b.days &&
		limit(a) === limit(b) &&
		same(filters(a), filters(b))
	);
}

/** This describes the range, never decides whether to disclose it. */
function span(
	q: Query,
	prior: Sent[],
	now: Sent[],
	say: Say,
	today: boolean,
): string {
	if (today) return say("today only");
	if (q.daily)
		return fill(say("up to {count} days back"), { count: dayCount(q) });
	// An undated count must not hide a date restriction lifted from the rows.
	const rows = prior.filter(({ query }) => query.pick === "rows");
	const comparable = q.pick === "rows" && rows.length ? rows : prior;
	const more =
		q.pick === "rows" &&
		comparable.some(
			({ query: old }) =>
				old.days === q.days &&
				same(filters(old), filters(q)) &&
				(old.pick !== "rows" || limit(old) < limit(q)),
		);
	const others = now.filter(
		({ query }) => query.from === q.from && !sameReading(query, q),
	);
	if (more && q.days && !others.length) return say("more records");
	const dates = q.days
		? fill(say("up to {count} days back"), { count: q.days })
		: say("all dates");
	const caps =
		q.pick === "rows" &&
		others.some(
			({ query }) => query.pick === "rows" && limit(query) !== limit(q),
		);
	return [
		dates,
		more && say("more records"),
		caps && fill(say("up to {count} records"), { count: limit(q) }),
	]
		.filter(Boolean)
		.join(" · ");
}

/** Compare the union of what reaches the reader, not pairs of queries or parts. */
export function readings(
	now: Sent[],
	before: Sent[],
	def: SpaceDef,
	live: SpaceDef | undefined,
	sources: Sources,
	say: Say,
	mode: "shared" | "part" | "removed" | "new" = "shared",
	opened?: (fact: unknown, rows?: Query) => void,
): string[] {
	const name = (from: Id) => origin(def, from, sources, say, live);
	const fields = (from: Id, ids: Id[], omit?: string) =>
		fieldsOf(
			def.kinds.find((k) => k.id === from),
			live?.kinds.find((k) => k.id === from),
			ids,
			say,
			omit,
		);
	if (mode === "new") {
		const kinds = now.flatMap(({ query: q }) =>
			q.onDays ? [q.from, q.onDays.from] : [q.from],
		);
		return [...new Set(kinds)].map(name);
	}
	const lines: {
		query: Query;
		ids: Id[];
		details: Set<string>;
		today: boolean;
	}[] = [];
	for (const { query: q, facts } of now) {
		const prior = before.filter((a) => a.query.from === q.from);
		const covering = prior.filter(({ query: a }) => {
			if (mode === "shared") return covers(a, q);
			// OnPage names changes of period, order and row count separately.
			return (
				a.pick === q.pick &&
				a.daily === q.daily &&
				(!q.daily || a.of === q.of) &&
				(mode === "removed" || same(filters(a), filters(q)))
			);
		});
		const added = [...facts].filter(
			([key]) =>
				(mode === "shared" || !key.startsWith("flag:")) &&
				!covering.some(
					(a) =>
						a.facts.has(key) ||
						(key.startsWith("daily:today:") &&
							(a.facts.has("daily:rows:number") ||
								a.facts.has(key.replace(":today:", ":rows:")))) ||
						(key === "newest" && a.facts.has("when")) ||
						(key.endsWith(":rounded") &&
							a.facts.has(key.replace(/:rounded$/, ":number"))) ||
						(key.startsWith("fallback:") &&
							a.facts.has(`text:${key.split(":")[2]}`)),
				),
		);
		if (!added.length) continue;
		const today =
			!!q.daily &&
			![...facts.keys()].some((key) => key.startsWith("daily:rows:"));
		let group = lines.find(
			({ query, today: wasToday }) =>
				query.from === q.from &&
				today === wasToday &&
				(mode !== "shared" || sameReading(query, q)),
		);
		if (!group) {
			group = { query: q, ids: [], details: new Set(), today };
			lines.push(group);
		}
		group.ids.push(...added.flatMap(([, ids]) => ids));
		const parts =
			mode !== "shared" && q.pick === "last" ? [] : [measure(q, say)];
		if (mode === "shared" || q.daily)
			parts.push(span(q, covering.length ? [] : prior, now, say, today));
		const by = (one: Query) => {
			const filters = [...(one.all ?? []), ...(one.any ?? [])].map((c) => c.f);
			const other = one.onDays;
			return [
				fields(one.from, filters),
				...(other
					? [
							name(other.from),
							fields(
								other.from,
								other.all.map((c) => c.f),
							),
						]
					: []),
			].filter(Boolean);
		};
		const conditions = by(q);
		if (opened) {
			// A sentence can be the same for two different filters or fields.
			// Only a row limit and a dated row window can shrink independently.
			const rows = q.pick === "rows";
			const source = [
				q.from,
				name(q.from),
				q.pick,
				...(q.daily ? [q.daily, q.of] : []),
				filters(q),
				conditions,
				rows ? !!q.days : q.days,
			];
			for (const [key, ids] of added)
				opened([source, key, fields(q.from, ids)], rows ? q : undefined);
		}
		if (conditions.length)
			parts.push(
				fill(say("filtered by {fields}"), { fields: listed(conditions, say) }),
			);
		if (!covering.length && mode !== "removed") {
			const gone = new Set(
				prior.flatMap(({ query: a }) =>
					same(filters(a), filters(q)) ? [] : by(a),
				),
			);
			if (gone.size)
				parts.push(
					fill(say("previous filter: {fields}"), {
						fields: listed([...gone], say),
					}),
				);
		}
		const detail = parts.filter(Boolean).join(" · ");
		if (detail) group.details.add(detail);
	}
	const rendered = lines.map((group) => {
		const { from } = group.query;
		const record = name(from);
		const labels = fields(
			from,
			group.ids,
			mode === "shared" ? undefined : record,
		);
		const heading = labels
			? fill(say("{record} ({fields})"), { record, fields: labels })
			: record;
		return [heading, ...group.details].join(" · ");
	});
	return [...new Set(rendered)];
}

export interface Disclosure {
	// Earlier saved plans had a single sentence.
	what: string[] | string;
	words: string;
	locale: string;
}

/** Names belong to delivery, not to the stored plan. */
export function addressed(
	info: Disclosure | undefined,
	people: readonly string[],
): string[] {
	if (!info || !people.length) return [];
	const names = new Intl.ListFormat(info.locale).format(people);
	const lines = Array.isArray(info.what) ? info.what : [info.what];
	return lines.map((what) => fill(info.words, { names, what }));
}

/** Reuse the live projection for all the versions on the sheet. */
export function comparedWith(
	live: SpaceDef,
	world: Pick<World, "sources" | "schedules">,
	say: Say,
	locale = "en",
) {
	const project = (def: SpaceDef) => {
		const view = sharedView(def);
		return {
			facts: sentBy(def, view),
			schedules: new Set(
				partsOf(view.def, "Schedule").map((el) => el.props.schedule),
			),
		};
	};
	const old = project(live);
	return (
		def: SpaceDef,
		opened?: (fact: unknown, rows?: Query) => void,
	): Disclosure | undefined => {
		const next = project(def);
		const what = readings(
			next.facts,
			old.facts,
			def,
			live,
			world.sources,
			say,
			"shared",
			opened,
		);
		for (const id of next.schedules) {
			if (old.schedules.has(id)) continue;
			const title = world.schedules.find((one) => one.id === id)?.title;
			if (title) {
				what.push(fill(say("Schedule: {title}"), { title }));
				opened?.(["schedule", id, title]);
			}
		}
		return what.length
			? { what, words: say("{names} will also see: {what}"), locale }
			: undefined;
	};
}
