import { type Prop, ROW_KEYS } from "../catalog.ts";
import { LIMITS } from "../limits.ts";
import type {
	Bound,
	CheckOptions,
	FaultCode,
	Id,
	Kind,
	Literal,
} from "../types.ts";
import { liveField, type Target } from "./kinds.ts";
import { type Paths, type PathType, typeOfLiteral } from "./paths.ts";
import { type KnownQueries, knownSource, liveKind } from "./queries.ts";
import { type Raw, type Reader, step } from "./reader.ts";
import { readWhere } from "./where.ts";

/** What the elements of a definition may refer to. */
export interface World {
	r: Reader;
	options: CheckOptions;
	kinds: ReadonlyMap<Id, Kind>;
	queries: KnownQueries;
	/** Every page id that was written. */
	pages: ReadonlySet<unknown>;
	paths: Paths;
}
/** Where a prop stands. */
interface Place {
	/** The query whose rows its element is drawn for. */
	repeat?: Id;
	/** What the part's own `query` or `queries` read. */
	targets: readonly Target[];
	/** The props beside it. */
	beside: Raw;
}

/** Expressions of the renderer that a Space does not take. */
const EXPRESSIONS: ReadonlyMap<string, [FaultCode, string]> = new Map([
	[
		"$computed",
		["computed", "nothing is worked out on the page; write a query for it"],
	],
	...["$bindState", "$bindItem"].map((key): [string, [FaultCode, string]] => [
		key,
		[
			"two_way",
			'a field names its place as text: "at": "/ui/<name>"; records go through Entry',
		],
	]),
	...[
		"$math",
		"$format",
		"$concat",
		"$count",
		"$truncate",
		"$pluralize",
		"$join",
	].map((key): [string, [FaultCode, string]] => [
		key,
		[
			"directive",
			"sums are queries, and a field's `unit` and `as` say how a number reads",
		],
	]),
]);

/** An object in place of a value: a binding, or a fault. */
function readBound(
	w: World,
	value: Raw,
	path: string,
	place: Place,
	wants: PathType | undefined,
): Bound | undefined {
	const { r } = w;
	const key = Object.keys(value).find((key) => key.startsWith("$"));
	if (!key)
		return r.add("wrong_type", path, "expected a plain value, got an object");
	if (key !== "$state" && key !== "$template") {
		const [code, say] = EXPRESSIONS.get(key) ?? [
			"unknown_expression" as const,
			'only { "$state": path } and { "$template": text } are known',
		];
		return r.add(code, step(path, key), say);
	}
	if (!wants) return r.add("not_bindable", path, "write the value itself here");
	r.only(value, path, [key]);
	const at = step(path, key);
	if (key === "$state") {
		const from = value.$state;
		const ok = w.paths.read(from, at, place.repeat, (type) => {
			if (type !== wants)
				r.add(
					"path_type",
					at,
					`${from} holds a ${type}, this takes a ${wants}${
						wants === "text" ? "; quote it with $template" : ""
					}`,
				);
		});
		return ok ? { $state: from as `/${string}` } : undefined;
	}
	if (wants !== "text")
		return r.add("not_bindable", at, "a template is text, this takes a number");
	const template = r.text(value.$template, at, LIMITS.text);
	if (template === undefined) return;
	const rest = template.replace(/\$\{([^}]*)\}/g, (_, from: string) => {
		if (from.endsWith("/value"))
			r.add(
				"path_type",
				at,
				`${from.slice(0, 64)} is a bare number; quote /text, which is already written out`,
			);
		else
			w.paths.read(from, at, place.repeat, (type) => {
				if (type === "check")
					r.add("path_type", at, `${from} is on or off, not words`);
			});
		return "";
	});
	if (rest.includes("${")) return r.add("bad_path", at, "a `${` is not closed");
	return { $template: template };
}

/** Reads one prop as the catalog describes it. */
export function readProp(
	w: World,
	prop: Prop,
	value: unknown,
	path: string,
	place: Place,
): unknown {
	const { r } = w;
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		const wants =
			(prop.is === "text" || prop.is === "number") && prop.bind
				? prop.is
				: undefined;
		return readBound(w, value as Raw, path, place, wants);
	}
	switch (prop.is) {
		case "text": {
			const text = r.text(value, path, prop.max);
			if (text?.includes("${"))
				return r.add(
					"bad_path",
					path,
					'words with a place in them are written { "$template": text }, where that is allowed',
				);
			return text;
		}
		case "number":
			return r.number(value, path, prop);
		case "flag":
			if (typeof value === "boolean") return value;
			return r.add("wrong_type", path, "must be true or false");
		case "pick":
			return r.pick(value, path, prop.of);
		case "literal": {
			if (typeof value === "string") return r.text(value, path, LIMITS.text);
			if (typeof value === "boolean") return value;
			return r.number(value, path);
		}
		case "query": {
			if (typeof value !== "string" || !w.queries.has(value))
				return r.add(
					"unknown_query",
					path,
					`must be one of: ${[...w.queries.keys()].join(", ") || "no query yet"}`,
				);
			const query = w.queries.get(value)?.query;
			if (
				query &&
				prop.needs &&
				!query.daily &&
				(query.pick === "rows") !== (prop.needs === "rows")
			)
				return r.add(
					"wrong_query",
					path,
					prop.needs === "rows"
						? 'needs a query with `pick: "rows"`'
						: "needs a query that answers one number, not rows",
				);
			return value;
		}
		case "kind":
			return liveKind(r, value, path, w.kinds)?.id;
		case "field": {
			const [target] = place.targets;
			if (!target) return value;
			const field = liveField(r, target, value, path);
			if (!field || field.type === prop.of) return field?.id;
			return r.add(
				"unknown_field",
				path,
				`\`${field.id}\` is a ${field.type} field, this takes a ${prop.of} field`,
			);
		}
		case "column": {
			if ((COLUMNS as readonly unknown[]).includes(value)) return value;
			const { targets } = place;
			if (
				typeof value === "string" &&
				(targets.length === 0 ||
					targets.some(({ kind, fields, partial }) => {
						const field = kind && fields.get(value);
						return partial || (field && !field.retired);
					}))
			)
				return value;
			return r.add(
				"unknown_field",
				path,
				`a column is ${COLUMNS.join(", ")} or a field in use of the table's kinds`,
			);
		}
		case "page":
			if (w.pages.has(value)) return value;
			return r.add(
				"unknown_page",
				path,
				`must be one of: ${[...w.pages].join(", ")}`,
			);
		case "source": {
			const id = r.id(value, path);
			return id && knownSource(r, w.options, id, path) ? id : undefined;
		}
		case "agent":
			return hostId(r, value, path, w.options.agents, "unknown_agent");
		case "schedule":
			return hostId(r, value, path, w.options.schedules, "unknown_schedule");
		case "ui": {
			const { to } = place.beside;
			const type =
				prop.holds !== "same as `to`"
					? prop.holds
					: ["string", "number", "boolean"].includes(typeof to)
						? typeOfLiteral(to as Literal)
						: undefined;
			return (
				type && w.paths.write(value, type, path, offered(place.beside, type))
			);
		}
		case "hash":
			if (typeof value === "string" && /^[0-9a-f]{64}$/.test(value))
				return value;
			return r.add("wrong_type", path, "must be the sha256 of the part's code");
		case "where":
			return readWhere(w, value, path, place.targets);
		case "list": {
			const { of } = prop;
			return r.list(
				value,
				path,
				prop,
				(item, path) => readProp(w, of, item, path, place) as unknown,
				of.is === "number" ? undefined : (item) => item,
			);
		}
	}
}
/** The values a Choice, a Toggle or a `set` press can write; undefined for a field that takes anything. */
function offered(
	{ choices, to }: Raw,
	type: PathType,
): readonly Literal[] | undefined {
	if (Array.isArray(choices)) return choices;
	if (to !== undefined) return [to as Literal];
	return type === "check" ? [true, false] : undefined;
}
const COLUMNS = [...ROW_KEYS.filter((key) => key !== "value"), "kind"];

function hostId(
	r: Reader,
	value: unknown,
	path: string,
	known: readonly string[] | undefined,
	code: FaultCode,
): string | undefined {
	const id = r.text(value, path, LIMITS.hostId);
	if (id === undefined || !known || known.includes(id)) return id;
	return r.add(
		code,
		path,
		`must be one of: ${known.join(", ") || "the host has none"}`,
	);
}

/** Reads the props of a part or a press by its table. */
export function readProps(
	w: World,
	table: Readonly<Record<string, Prop>>,
	raw: Raw,
	path: string,
	place: { repeat?: Id; targets?: readonly Target[]; also?: readonly string[] },
): Raw {
	const { r } = w;
	r.only(raw, path, [...(place.also ?? []), ...Object.keys(table)]);
	const at: Place = {
		repeat: place.repeat,
		targets: place.targets ?? [],
		beside: raw,
	};
	const out: Raw = {};
	for (const [key, prop] of Object.entries(table)) {
		const value = (prop.optional ? r.may : r.need).call(
			r,
			raw,
			path,
			key,
			(value: unknown, path: string) => readProp(w, prop, value, path, at),
		);
		if (value !== undefined) out[key] = value;
		else if (prop.is === "ui") w.paths.incomplete = true;
	}
	return out;
}
