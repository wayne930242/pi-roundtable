import type { SQL } from "bun";
import type { PlanFault } from "../api-types.ts";
import { checkDef } from "../definition.ts";
import { answerQuery } from "../query.ts";
import { sourceOf } from "../rules/queries.ts";
import type {
	Checked,
	El,
	Fault,
	FaultCode,
	Id,
	Query,
	SourceInfo,
	SpaceDef,
} from "../types.ts";
import type { World } from "./world.ts";

/** The checks a plan passes without a browser: layer A. */

/** JSON with its keys in order: a stored definition comes back with them in another one. */
const sorted = (value: unknown): string | undefined =>
	JSON.stringify(value, (_, one: unknown) =>
		one !== null && typeof one === "object" && !Array.isArray(one)
			? Object.fromEntries(
					Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1)),
				)
			: one,
	);
export const same = (a: unknown, b: unknown): boolean =>
	sorted(a) === sorted(b);

export const elementsOf = (def: Pick<SpaceDef, "pages">): Map<Id, El> =>
	new Map(def.pages.flatMap(({ els }) => Object.entries(els)));

/** What an element or a query names of the host, and where in its JSON. */
function* namedBy({
	props,
	on,
}: El): Generator<[kind: "agent" | "schedule" | "source", id: string]> {
	const { press } = on ?? {};
	if (press?.do === "task") yield ["agent", press.agent];
	if (press?.do === "refresh") yield ["source", press.source];
	if (typeof props.schedule === "string") yield ["schedule", props.schedule];
	if (typeof props.refresh === "string") yield ["source", props.refresh];
}
const seriesOf = ({ from, onDays }: Query) =>
	[from, onDays?.from ?? ""].flatMap((from) => sourceOf(from) ?? []);

const GONE = {
	agent: "unknown_agent",
	schedule: "unknown_schedule",
	source: "unknown_source",
} as const satisfies Record<string, FaultCode>;

/**
 * Whether a definition may go live after `base`, on the host as it is now. What it names has to be
 * there. An element or query that is live already and stays as it is may go on naming what is gone:
 * its part says so, and nobody asked to change it.
 */
export function fitting(
	input: unknown,
	{ base, past, world }: { base?: SpaceDef; past: SpaceDef[]; world: World },
): Checked {
	const live: Pick<SpaceDef, "pages" | "queries"> = base ?? {
		pages: [],
		queries: {},
	};
	const agents = new Set(world.knights.map(({ id }) => id));
	const schedules = new Set(world.schedules.map(({ id }) => id));
	const { sources } = world;
	const known = {
		agents: new Set(agents),
		schedules: new Set(schedules),
		sources: { ...sources } as Record<Id, SourceInfo>,
	};
	const source = (id: Id, series?: Id) => {
		const info = known.sources[id] ?? { name: id, series: {} };
		known.sources[id] = {
			...info,
			series: {
				...(series !== undefined && { [series]: { name: series } }),
				...info.series,
			},
		};
	};
	for (const el of elementsOf(live).values())
		for (const [kind, id] of namedBy(el))
			if (kind === "source") source(id);
			else known[`${kind}s`].add(id);
	for (const query of Object.values(live.queries))
		for (const ref of seriesOf(query)) source(ref.source, ref.series);

	const checked = checkDef(input, base, {
		// Where the host can test a custom part, slice C1 says so here.
		runner: false,
		sources: known.sources,
		agents: [...known.agents],
		schedules: [...known.schedules],
		past,
	});
	if (!checked.ok) return checked;
	const faults: Fault[] = [];
	const add = (kind: keyof typeof GONE, id: string, path: string) =>
		faults.push({
			code: GONE[kind],
			path,
			say: `the ${kind} \`${id}\` is not there now; name one that is, or leave the part exactly as it is live`,
		});
	const before = elementsOf(live);
	for (const [index, page] of checked.def.pages.entries())
		for (const [id, el] of Object.entries(page.els)) {
			if (same(el, before.get(id))) continue;
			const path = `/pages/${index}/els/${id}`;
			for (const [kind, name] of namedBy(el))
				if (
					!(kind === "source"
						? Object.hasOwn(sources, name)
						: { agent: agents, schedule: schedules }[kind].has(name))
				)
					add(kind, name, path);
		}
	for (const [id, query] of Object.entries(checked.def.queries)) {
		if (same(query, live.queries[id])) continue;
		for (const ref of seriesOf(query))
			if (!Object.hasOwn(sources[ref.source]?.series ?? {}, ref.series))
				add("source", `${ref.source}.${ref.series}`, `/queries/${id}`);
	}
	return faults.length ? { ok: false, faults } : checked;
}

/** Why a plan that was fine when it was drawn is not any more. */
export function faultOf(faults: readonly Fault[]): PlanFault {
	const has = (code: FaultCode) => faults.some((fault) => fault.code === code);
	if (has("unknown_agent")) return "knight_gone";
	if (has("unknown_schedule")) return "schedule_gone";
	return has("unknown_source") ? "source_gone" : "unfit";
}

/**
 * Lets the database work out every query over no record at all: they are asked for a Space and an
 * owner that nobody is, so nothing kept is read.
 */
export function runQueries(
	sql: SQL,
	def: SpaceDef,
	{
		sources,
		ms,
		signal,
	}: { sources: World["sources"]; ms: number; signal: AbortSignal },
): Promise<unknown> {
	const nobody = crypto.randomUUID();
	return sql.begin("read only", async (tx) => {
		await tx`SELECT set_config('statement_timeout', ${`${ms}`}, true)`;
		for (const query of Object.values(def.queries)) {
			signal.throwIfAborted();
			await answerQuery(
				tx,
				{
					team: nobody,
					owner: nobody,
					space: nobody,
					now: new Date(),
					zone: "UTC",
					sources,
					words: {},
				},
				def,
				query,
			);
		}
	});
}
