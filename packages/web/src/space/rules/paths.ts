import type { Id, Literal } from "../types.ts";
import { liveField } from "./kinds.ts";
import type { KnownQueries } from "./queries.ts";
import type { Reader } from "./reader.ts";

/** What a place in the state holds. A choice reads as text. */
export type PathType = "number" | "text" | "check";
export const typeOfLiteral = (value: Literal): PathType =>
	typeof value === "number"
		? "number"
		: typeof value === "string"
			? "text"
			: "check";

const NAME = "([a-z][a-z0-9_]{0,31})";
const UI = new RegExp(`^/ui/${NAME}$`);
const DATA = new RegExp(`^/data/${NAME}/(value|text|when)$`);
const ROW = new RegExp(`^/data/${NAME}/row/${NAME}$`);
const HOW =
	"/data/<query>/value|text|when, /ui/<name>, or inside a repeat /data/<query>/row/<field>|text|value|when";

export const isUiPath = (path: unknown): path is `/ui/${string}` =>
	typeof path === "string" && UI.test(path) && path !== "/ui/constructor";

/** Takes the type of a place, and for one under `/ui` the only values it can hold, when they are known. */
type Use = (type: PathType, offers?: readonly Literal[]) => void;
interface Written {
	type: PathType;
	/** Where the first writer stands. */
	path: string;
	offers?: readonly Literal[];
}

/** A path below `/data/<query>/row/`, as the renderer reads it from one row. */
export function inRow(path: string): { query: Id; item: string } | undefined {
	const [, query, key] = ROW.exec(path) ?? [];
	if (!query || !key) return;
	return { query, item: ROW_VALUES.has(key) ? key : `vals/${key}` };
}
const ROW_VALUES: ReadonlyMap<string, PathType> = new Map([
	["text", "text"],
	["value", "number"],
	["when", "text"],
]);

/**
 * Follows the places a page reads and writes. What `/ui` holds is known only once every element
 * was read, so its uses are kept until `settle`.
 */
export class Paths {
	readonly #writes = new Map<string, Written>();
	readonly #reads: { ui: string; path: string; use: Use }[] = [];
	/** An element or prop that may write a place could not be read; a missing writer is then no news. */
	incomplete = false;

	constructor(
		private readonly r: Reader,
		private readonly queries: KnownQueries,
	) {}

	/**
	 * A field or a press that writes `ui`, or undefined when that place cannot be written. `offers`
	 * are the only values it writes; without them it writes anything of its type.
	 */
	write(
		ui: unknown,
		type: PathType,
		path: string,
		offers?: readonly Literal[],
	): `/ui/${string}` | undefined {
		if (!isUiPath(ui))
			return this.r.add(
				"read_only",
				path,
				"only /ui/<name> can be written from a page",
			);
		const first = this.#writes.get(ui);
		if (first && first.type !== type)
			return this.r.add(
				"path_type",
				path,
				`${ui} already holds a ${first.type} (${first.path})`,
			);
		this.#writes.set(ui, {
			type,
			path: first?.path ?? path,
			offers:
				offers &&
				(first ? first.offers && [...first.offers, ...offers] : offers),
		});
		return ui;
	}

	/**
	 * Looks a place up and hands its type to `use`. `repeat` is the query whose rows the element
	 * is drawn for. False when the place is a fault.
	 */
	read(
		value: unknown,
		path: string,
		repeat: Id | undefined,
		use: Use,
	): value is `/${string}` {
		const { r } = this;
		const fault = (...fault: Parameters<Reader["add"]>) => {
			r.add(...fault);
			return false;
		};
		if (typeof value !== "string" || value.endsWith("/constructor"))
			return fault("bad_path", path, `write ${HOW}`);
		if (UI.test(value)) {
			this.#reads.push({ ui: value, path, use });
			return true;
		}
		const row = ROW.exec(value);
		const [, id, key] = row ?? DATA.exec(value) ?? [];
		if (!id || !key) return fault("bad_path", path, `write ${HOW}`);
		if (!this.queries.has(id))
			return fault("unknown_query", path, `there is no query \`${id}\``);
		const known = this.queries.get(id);
		if (row) {
			if (repeat !== id)
				return fault(
					"unknown_path",
					path,
					`rows are read only inside an element that repeats over \`${id}\``,
				);
			const type = ROW_VALUES.get(key);
			if (type) use(type);
			else if (known) {
				const field = liveField(r, known.target, key, path);
				if (!field) return false;
				use(field.type === "choice" ? "text" : field.type);
			}
			return true;
		}
		if (known?.query.pick === "rows" && !known.query.daily)
			return fault(
				"wrong_query",
				path,
				`\`${id}\` answers rows, not one value; add a query for the number`,
			);
		use(key === "value" ? "number" : "text");
		return true;
	}

	settle(): void {
		for (const { ui, path, use } of this.#reads) {
			const write = this.#writes.get(ui);
			if (write) use(write.type, write.offers);
			else if (!this.incomplete)
				this.r.add(
					"unknown_path",
					path,
					`no field and no \`set\` press writes ${ui}`,
				);
		}
	}
}
