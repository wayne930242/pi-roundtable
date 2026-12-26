// The server of Spaces in memory, behind the routes the page calls, for the tests of the page. It
// can be out of reach, or take a write and lose the answer, as a bad connection does. The routes
// themselves are tested against a real host in `src/space/routes.test.ts` and `space/host.test.ts`.
import type {
	RecordAdd,
	RecordChange,
	SourceCopy,
	SpaceCard,
	SpaceData,
	SpacePress,
	SpaceRecord,
	SpaceView,
} from "../../src/api-types.ts";
import {
	answerHead,
	answerOf,
	holds,
	type NumberWords,
	numberField,
	rowOf,
	rowsAnswer,
} from "../../src/space/answers.ts";
import { whenOf } from "../../src/space/clock.ts";
import { health, healthHost } from "../../src/space/example/health.ts";
import { offersDays } from "../../src/space/parts.ts";
import { sampleAnswers, sampleOf } from "../../src/space/sample.ts";
import type {
	QueryAnswer,
	QueryRow,
	SpaceDef,
	Vals,
} from "../../src/space/types.ts";
import { valuesOf } from "../../src/space/values.ts";

export const uuid = (n: number): string =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface Held {
	id: string;
	kind: string;
	at: string;
	vals: Vals;
	version: number;
	gone?: boolean;
	by?: string;
}
interface Seed {
	/** Query order and filters that the reader's definition does not carry. */
	sourceDef?: SpaceDef;
	cover?: SpaceCard["cover"];
	def?: SpaceDef;
	empty?: boolean;
	name?: string;
	more?: Partial<SpaceView>;
}
interface Kept {
	sourceDef?: SpaceDef;
	cover?: SpaceCard["cover"];
	view: SpaceView;
	records: Held[];
	empty: boolean;
}
export interface SpaceCall {
	method: string;
	path: string;
	body: Record<string, unknown>;
}

/** Routes that another fixture adds, asked first; none for a path that is not its own. */
export type MoreRoutes = (
	method: string,
	parts: string[],
	query: URLSearchParams,
	body: Record<string, unknown>,
) => Response | undefined;

/** The samples are of its January. */
const NOW = new Date("2026-02-01T00:00:00Z");
const refusal = (status: number, code: string, more: object = {}) =>
	Response.json({ error: "Refused.", code, ...more }, { status });

export function spaceServer(seeds: Seed[] = [{}], words: NumberWords = {}) {
	const spaces = new Map<string, Kept>();
	const calls: SpaceCall[] = [];
	const receipts = new Map<string, { body: string; answer: object }>();
	let made = 100;

	const put = ({
		def = health,
		empty = false,
		name,
		more,
		sourceDef,
		cover,
	}: Seed): string => {
		const id = uuid(spaces.size + 1);
		spaces.set(id, {
			...(sourceDef && { sourceDef }),
			...(cover && { cover }),
			empty,
			records: empty
				? []
				: def.kinds.flatMap((kind) =>
						sampleOf(kind).map((one) => ({ ...one, version: 1 })),
					),
			view: {
				id,
				name: name ?? `Health ${spaces.size + 1}`,
				cloth: "pine",
				by: null,
				people: [],
				archivedAt: null,
				version: 1,
				rev: 1,
				def,
				schedules: {
					"daily-recovery": {
						title: "Daily recovery",
						nextRun: "2026-02-01T09:30:00Z",
						lastRun: "2026-01-31T09:30:00Z",
						lastStatus: "ran",
					},
				},
				knights: { health: "Nurse" },
				...more,
			},
		});
		return id;
	};
	for (const seed of seeds) put(seed);

	const record = ({ view }: Kept, held: Held): SpaceRecord => {
		const kind = view.def.kinds.find((one) => one.id === held.kind);
		if (!kind) throw new Error(`no kind ${held.kind}`);
		return {
			...rowOf(
				kind,
				{ from: kind.id, pick: "rows" },
				{
					...held,
					when: whenOf(held.at, "UTC", NOW),
				},
				words,
			),
			kind: kind.id,
			version: held.version,
			...(held.gone && { gone: true as const }),
		};
	};

	/** What the queries answer: those over records from the records, those of a source from the samples. */
	const answers = (
		{ view: { def }, empty, records }: Kept,
		count = 14,
	): Record<string, QueryAnswer> => {
		const sources = healthHost.sources ?? {};
		const samples = sampleAnswers(def, {
			...words,
			sources,
			empty,
			count,
			...(server.until && { until: server.until }),
		});
		return Object.fromEntries(
			Object.entries(def.queries).map(([id, query]) => {
				const kind = def.kinds.find((one) => one.id === query.from);
				if (!kind) return [id, samples[id] as QueryAnswer];
				if (query.daily) {
					const answer = sampleAnswers(
						{ ...def, queries: { [id]: query } },
						{
							...words,
							sources,
							count,
							...(server.until && { until: server.until }),
							records: (kind) =>
								records
									.filter((one) => one.kind === kind.id && !one.gone)
									.sort((a, b) => b.at.localeCompare(a.at)),
						},
					);
					return [id, answer[id] as QueryAnswer];
				}
				const rows: QueryRow[] = records
					.filter((one) => one.kind === kind.id && !one.gone)
					.sort((a, b) => (a.at < b.at ? 1 : -1))
					.map((one) =>
						rowOf(
							kind,
							query,
							{ ...one, when: whenOf(one.at, "UTC", NOW) },
							words,
						),
					)
					.filter(
						({ vals }) =>
							(query.all ?? []).every((cond) => holds(cond, vals)) &&
							(!query.any || query.any.some((cond) => holds(cond, vals))),
					);
				const head = answerHead(def, query, sources);
				if (query.pick === "rows") return [id, rowsAnswer(head, query, rows)];
				const [last] = rows;
				const numbers = rows.flatMap(({ value }) => value ?? []);
				const value =
					query.pick === "count"
						? rows.length
						: query.pick === "last"
							? (last?.value ?? null)
							: numbers.length
								? numbers.reduce((sum, one) => sum + one, 0) / numbers.length
								: null;
				return [
					id,
					answerOf(
						head,
						query,
						numberField(query, kind),
						{
							value,
							at: last?.at ?? null,
							when: last?.when ?? "",
							...(last && { text: last.text }),
						},
						words,
					),
				];
			}),
		);
	};

	const card = ({ view, empty, cover }: Kept): SpaceCard => ({
		id: view.id,
		name: view.name,
		cloth: view.cloth,
		by: view.by,
		people: view.people,
		archivedAt: view.archivedAt,
		cover: view.by
			? (cover ?? null)
			: {
					lead: empty
						? { name: "Sleep", text: "—", when: "" }
						: { name: "Sleep", text: "6 h 48 min", when: "1/31" },
					bars: empty ? [] : [400, 420, 380, 450, 410, 390, 408],
					list: null,
				},
	});

	const server = {
		spaces,
		calls,
		put,
		/** Requests fail before they arrive. */
		down: false,
		/** How many of the next writes are taken while their answer is lost. */
		lose: 0,
		/** The last day the samples of a source have, when it is not the usual one. */
		until: undefined as Date | undefined,
		/** While set, every request is answered with this status and does nothing, as for a login that cannot be checked. */
		bar: undefined as number | undefined,
		/** The next write is done, and answered with this status all the same. */
		barAfter: undefined as number | undefined,
		/** While set, every answer waits for it. */
		hold: undefined as Promise<void> | undefined,
		more: undefined as MoreRoutes | undefined,
		/** Queries that cannot be read. */
		failed: [] as string[],
		/** The next write is refused so. */
		refuse: undefined as Response | undefined,
		/** How the copy of the watch stands, beside its age. */
		watch: {} as Partial<SourceCopy>,
		/** What the presses did, each once. */
		pressed: [] as SpacePress[],
		space(id = uuid(1)): Kept {
			const kept = spaces.get(id);
			if (!kept) throw new Error(`no Space ${id}`);
			return kept;
		},
		writes: () => calls.filter(({ method }) => method !== "GET"),
		/** The answer to a request about Spaces, or none for any other. */
		async answer(
			path: string,
			query: URLSearchParams,
			init?: RequestInit,
		): Promise<Response | undefined> {
			if (!/^api\/spaces(\/|$)/.test(path)) return undefined;
			if (server.down) throw new TypeError("offline");
			const method = init?.method ?? "GET";
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			calls.push({
				method,
				path: path.slice("api/".length) + (query.size ? `?${query}` : ""),
				body,
			});
			const barred = (status: number) =>
				Response.json({ error: "Not found." }, { status });
			if (server.bar) return barred(server.bar);
			const parts = path.split("/").slice(2);
			const response =
				server.more?.(method, parts, query, body) ??
				(method === "GET" ? read(parts, query) : write(method, parts, body));
			if (server.hold) await server.hold;
			if (method !== "GET" && server.lose > 0) {
				server.lose -= 1;
				throw new TypeError("the answer was lost");
			}
			if (method !== "GET" && server.barAfter) {
				const status = server.barAfter;
				server.barAfter = undefined;
				return barred(status);
			}
			return response;
		},
	};

	function read([id, what]: string[], query: URLSearchParams): Response {
		if (!id) {
			const all = [...spaces.values()];
			const live = all.filter(({ view }) => !view.archivedAt);
			const asked =
				query.get("archived") === "1"
					? all.filter(({ view }) => view.archivedAt)
					: live;
			return Response.json({
				spaces: asked.map(card),
				archived: all.length - live.length,
			});
		}
		const kept = spaces.get(id);
		if (!kept) return Response.json({ error: "Not found." }, { status: 404 });
		if (!what) return Response.json(kept.view);
		const asked = query.get("q")?.split(",");
		const days = Number(query.get("days") ?? 0);
		const { def } = kept.view;
		const [one = ""] = asked ?? [];
		const own = def.queries[one];
		if (days && days !== own?.days && !offersDays(def, one, days))
			return refusal(409, "changed");
		const queries = { ...def.queries };
		for (const id of Object.keys(queries)) {
			const original = kept.sourceDef?.queries[id];
			if (original) queries[id] = original;
		}
		if (days && own) queries[one] = { ...(queries[one] ?? own), days };
		const all = answers(
			{ ...kept, view: { ...kept.view, def: { ...def, queries } } },
			days || undefined,
		);
		const data: SpaceData = {
			version: kept.view.version,
			rev: kept.view.rev,
			answers: Object.fromEntries(
				Object.entries(all).filter(
					([name]) =>
						(!asked || asked.includes(name)) && !server.failed.includes(name),
				),
			),
			failed: server.failed,
			sources: {
				watch: {
					name: "Watch",
					at: kept.empty ? null : "2026-01-31T07:12:00Z",
					when: kept.empty ? "" : "1/31 07:12",
					...server.watch,
				},
			},
		};
		return Response.json(data);
	}

	function write(
		method: string,
		[id = "", what, rid, restore]: string[],
		body: Record<string, unknown>,
	): Response {
		const kept = spaces.get(id);
		if (!kept) return Response.json({ error: "Not found." }, { status: 404 });
		const text = JSON.stringify(body);
		const requestId = String(body.requestId);
		const receipt = receipts.get(requestId);
		if (receipt)
			return receipt.body === text
				? Response.json(receipt.answer)
				: refusal(409, "reused");
		if (server.refuse) {
			const { refuse } = server;
			server.refuse = undefined;
			return refuse;
		}
		if (what === "press") {
			const answer = press(kept, body as unknown as SpacePress);
			if (answer instanceof Response) return answer;
			receipts.set(requestId, { body: text, answer });
			return Response.json(answer);
		}
		const done = (held: Held) => {
			kept.view = { ...kept.view, rev: kept.view.rev + 1 };
			const answer = { record: record(kept, held), rev: kept.view.rev };
			receipts.set(requestId, { body: text, answer });
			return Response.json(answer);
		};
		if (method === "POST" && !rid) {
			const { kind: name, vals, at } = body as unknown as RecordAdd;
			const kind = kept.view.def.kinds.find((one) => one.id === name);
			if (!kind) return refusal(409, "changed");
			const checked = valuesOf(kind, vals);
			if (checked === "changed") return refusal(409, "changed");
			if ("fields" in checked) return refusal(400, "values", checked);
			made += 1;
			const held: Held = {
				id: uuid(made),
				kind: name,
				at: at ?? new Date().toISOString(),
				vals: checked.vals,
				version: 1,
			};
			kept.records.push(held);
			return done(held);
		}
		const held = kept.records.find((one) => one.id === rid);
		if (!held) return Response.json({ error: "Not found." }, { status: 404 });
		if (body.version !== held.version || (held.gone ?? false) !== !!restore)
			return refusal(409, "stale", { current: record(kept, held) });
		if (method === "PATCH") {
			const kind = kept.view.def.kinds.find((one) => one.id === held.kind);
			const checked =
				kind &&
				valuesOf(kind, (body as unknown as RecordChange).vals ?? {}, held.vals);
			if (!checked || checked === "changed") return refusal(409, "changed");
			if ("fields" in checked) return refusal(400, "values", checked);
			held.vals = checked.vals;
		} else held.gone = !restore;
		held.version += 1;
		return done(held);
	}
	/** Carries a press out as the host does, as far as the page is told of it. */
	function press(kept: Kept, ask: SpacePress): Response | object {
		const { view } = kept;
		const el = view.def.pages.find(({ els }) => ask.el in els)?.els[ask.el];
		if (!el || ask.version !== view.version) return refusal(409, "changed");
		server.pressed.push(ask);
		if (ask.act) {
			const [name = "", schedule] = Object.entries(view.schedules)[0] ?? [];
			if (!schedule) return refusal(409, "gone");
			const { paused: _, asked: __, ...rest } = schedule;
			kept.view = {
				...view,
				schedules: {
					[name]: {
						...rest,
						...(ask.act === "pause" && {
							paused: true as const,
							nextRun: null,
						}),
						...(ask.act === "run" && { asked: "waiting" as const }),
					},
				},
			};
			return {};
		}
		if (el.type === "Numbers") {
			server.watch = { busy: true };
			return {};
		}
		made += 1;
		const run = { task: uuid(made), state: "starting" as const };
		kept.view = {
			...view,
			runs: { [ask.el]: { ...run, at: NOW.toISOString(), when: "2/1 00:00" } },
		};
		return { task: run.task };
	}
	return server;
}
export type SpaceServer = ReturnType<typeof spaceServer>;
