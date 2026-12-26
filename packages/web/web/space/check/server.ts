import type {
	RecordAdd,
	RecordChange,
	RecordTouch,
	SpaceData,
	SpacePress,
	SpaceRecord,
	SpaceSchedule,
	SpaceView,
} from "../../../src/api-types.ts";
import { rowOf } from "../../../src/space/answers.ts";
import {
	checkAnswers,
	checkRecords,
	sampleDay,
} from "../../../src/space/check/samples.ts";
import type { CheckAct, CheckSpace } from "../../../src/space/check/types.ts";
import { dayOf, whenOf } from "../../../src/space/clock.ts";
import { isPart, placed } from "../../../src/space/parts.ts";
import type { SampleRecord } from "../../../src/space/sample.ts";
import type { Id, Kind, SpaceDef, Vals } from "../../../src/space/types.ts";
import { type Given, valuesOf } from "../../../src/space/values.ts";
import { ApiFailure } from "../../lib/api.ts";
import { PocketServer } from "../../lib/pocket-server.ts";
import { time } from "../parts/bits.tsx";

interface Kept extends SampleRecord {
	version: number;
	gone?: true;
}

const refusal = (status: number, code: string, more: object = {}) =>
	new ApiFailure(code, undefined, status, { error: code, code, ...more });
const nothing = () => new ApiFailure("Not found", undefined, 404, {});

/**
 * Stands where the server is on the real page, and is the only one that anything on this page
 * reaches: it answers from invented records, notes what is asked of it, and knows nobody.
 */
export class CheckServer extends PocketServer {
	readonly acts: CheckAct[] = [];
	readonly refused: string[] = [];
	readonly #now: Date;
	readonly #today: string;
	readonly #records: Kept[];
	readonly #paused = new Set<string>();
	#rev = 1;

	constructor(
		private readonly space: CheckSpace,
		private readonly empty: boolean,
		now = new Date(),
	) {
		super("check");
		this.#now = sampleDay(now);
		this.#today = now.toISOString().slice(0, 10);
		this.#records = empty
			? []
			: space.def.kinds.flatMap((kind) =>
					checkRecords(kind, this.#now).map((record) => ({
						...record,
						version: 1,
					})),
				);
	}

	override async ask<T>(
		path: string,
		{ method = "GET", body }: { method?: string; body?: unknown } = {},
	): Promise<T> {
		const [where = "", search] = path.split("?");
		const [, id, area, record, action] = where.split("/");
		if (method === "GET" && id === undefined)
			return { spaces: [], archived: 0 } as T;
		// Nobody has a Builder in here.
		if (id !== this.space.id) throw nothing();
		if (method === "GET" && area === undefined) return this.#view() as T;
		if (method === "GET" && area === "data")
			return this.#data(new URLSearchParams(search)) as T;
		if (area === "press" && method === "POST")
			return this.#press(body as SpacePress) as T;
		if (area !== "records") throw nothing();
		if (method === "POST" && record === undefined)
			return this.#add(body as RecordAdd) as T;
		const old = this.#records.find((one) => one.id === record);
		if (!old) throw nothing();
		if (method === "PATCH") return this.#change(old, body as RecordChange) as T;
		if (method === "DELETE" || action === "restore")
			return this.#touch(old, body as RecordTouch, method === "DELETE") as T;
		throw nothing();
	}

	#view(): SpaceView {
		const { id, name, cloth, def } = this.space;
		const elements = def.pages.flatMap(placed);
		const schedules = elements.filter(isPart("Schedule"));
		const knights = elements.flatMap(({ on }) =>
			on?.press?.do === "task" ? on.press.agent : [],
		);
		return {
			id,
			name,
			cloth,
			by: null,
			people: [],
			archivedAt: null,
			version: 1,
			rev: this.#rev,
			def,
			schedules: Object.fromEntries(
				schedules.map(({ props: { schedule } }) => [
					schedule,
					this.#schedule(schedule),
				]),
			),
			knights: Object.fromEntries(knights.map((one) => [one, "Knight"])),
		};
	}
	#schedule(id: string): SpaceSchedule {
		const paused = this.#paused.has(id);
		return {
			title: "Schedule",
			nextRun: paused ? null : this.#now.toISOString(),
			...(paused && { paused }),
		};
	}

	#data(asked: URLSearchParams): SpaceData {
		const { def, sources } = this.space;
		const days = Number(asked.get("days")) || undefined;
		const wanted = asked.get("q")?.split(",") ?? Object.keys(def.queries);
		const queries = Object.fromEntries(
			wanted.flatMap((id) => {
				const query = def.queries[id];
				return query ? [[id, days ? { ...query, days } : query]] : [];
			}),
		);
		return {
			version: 1,
			rev: this.#rev,
			answers: checkAnswers({ ...def, queries } satisfies SpaceDef, {
				sources,
				time,
				until: this.#now,
				empty: this.empty && !this.#records.length,
				// A date edit can change which entry is last. Stable ties keep the
				// newest addition first, including writes at the sample hour.
				records: ({ id }) =>
					this.#records
						.filter((one) => one.kind === id && !one.gone)
						.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
			}),
			failed: [],
			sources: Object.fromEntries(
				Object.entries(sources).map(([id, { name }]) => {
					const at = this.#now.toISOString();
					return [id, { name, at, when: whenOf(at, "UTC") }];
				}),
			),
		};
	}

	// ── What is asked of it ──

	#kind(id: Id): Kind {
		const kind = this.space.def.kinds.find(
			(one) => one.id === id && !one.retired,
		);
		if (!kind) throw this.#no(`there is no kind \`${id}\``, "changed");
		return kind;
	}
	#no(said: string, code: string, more: object = {}): ApiFailure {
		this.refused.push(said);
		return refusal(code === "values" ? 400 : 409, code, more);
	}
	#fitting(kind: Kind, given: Given, before?: Vals): Vals {
		const read = valuesOf(kind, given, before);
		if (read === "changed")
			throw this.#no(
				`\`${kind.id}\` has no such field: ${JSON.stringify(given)}`,
				"changed",
			);
		if ("fields" in read)
			throw this.#no(
				`\`${kind.id}\` does not take this: ${JSON.stringify(read.fields)}`,
				"values",
				read,
			);
		return read.vals;
	}
	#saved(record: Kept): { record: SpaceRecord; rev: number } {
		this.#rev += 1;
		const { id, at, vals, version, gone } = record;
		const kind = this.#kind(record.kind);
		return {
			record: {
				...rowOf(
					kind,
					{ from: kind.id, pick: "rows" },
					{ id, at, vals, version, when: whenOf(at, "UTC") },
					{ time },
				),
				kind: kind.id,
				version,
				...(gone && { gone }),
			},
			rev: this.#rev,
		};
	}

	/** Until the first sample hour only today's writes belong on yesterday's
	 * sample day. A date chosen for a future plan stays where it was put. */
	#stamp(at: string): string {
		const sample = this.#now.toISOString();
		return this.#today > sample.slice(0, 10) && dayOf(at, "UTC") === this.#today
			? sample
			: at;
	}
	#add({ kind: id, at, vals: given }: RecordAdd) {
		const kind = this.#kind(id);
		const vals = this.#fitting(kind, given);
		this.acts.push({ do: "add", kind: id, vals });
		const record: Kept = {
			id: crypto.randomUUID(),
			kind: id,
			at: this.#stamp(at ?? new Date().toISOString()),
			vals,
			version: 1,
		};
		this.#records.unshift(record);
		return this.#saved(record);
	}
	#isAt(old: Kept, version: number): void {
		if (old.version !== version) throw this.#no("an old version", "stale");
	}
	#change(old: Kept, { version, at, vals = {} }: RecordChange) {
		this.#isAt(old, version);
		const kind = this.#kind(old.kind);
		old.vals = this.#fitting(kind, vals, old.vals);
		if (at !== undefined) old.at = this.#stamp(at);
		old.version += 1;
		this.acts.push({ do: "change", kind: old.kind, vals });
		return this.#saved(old);
	}
	#touch(old: Kept, { version }: RecordTouch, gone: boolean) {
		this.#isAt(old, version);
		if (gone) old.gone = true;
		else delete old.gone;
		old.version += 1;
		this.acts.push({ do: gone ? "remove" : "restore", kind: old.kind });
		return this.#saved(old);
	}
	#press({ el, act }: SpacePress): object {
		const found = this.space.def.pages
			.flatMap(({ els }) => (els[el] ? [els[el]] : []))
			.at(0);
		if (!found) throw this.#no(`there is no element \`${el}\``, "changed");
		this.acts.push({ do: "press", el, ...(act && { act }) });
		if (isPart("Schedule")(found)) {
			if (act === "pause") this.#paused.add(found.props.schedule);
			if (act === "resume") this.#paused.delete(found.props.schedule);
		}
		this.#rev += 1;
		return found.on?.press?.do === "task" ? { task: crypto.randomUUID() } : {};
	}
}
