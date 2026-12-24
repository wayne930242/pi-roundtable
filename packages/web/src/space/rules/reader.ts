import { RESERVED_IDS } from "../catalog.ts";
import { LIMITS } from "../limits.ts";
import type { Fault, FaultCode, Id } from "../types.ts";

export type Raw = Record<string, unknown>;

const ID = /^[a-z][a-z0-9_]{0,31}$/;
const CONTROL = /(?![\n\t])\p{Cc}/u;

/** Keys the renderer or HTML would understand and a Space does not have, wherever they turn up. */
const REFUSED: ReadonlyMap<string, [FaultCode, string]> = new Map(
	(
		[
			[
				["watch", "onSuccess", "onError", "confirm", "preventDefault"],
				"loop",
				"nothing may run by itself or after something else; use `on.press`",
			],
			[
				["checks", "validateOn", "pattern", "regex"],
				"pattern",
				"limits come from the field's type, `min`, `max` and `choices`",
			],
			[
				["src", "href", "url", "link"],
				"address",
				"a Space holds no address, picture or link",
			],
			[
				["className", "class", "style", "css"],
				"style",
				"the host draws every part in its own look",
			],
		] as const
	).flatMap(([keys, code, say]) =>
		keys.map((key): [string, [FaultCode, string]] => [key, [code, say]]),
	),
);

/** A JSON pointer one step further. A key may be anything a caller sent, so it is cut short. */
export const step = (path: string, key: string | number): string =>
	`${path}/${String(key).slice(0, 64).toWellFormed().replaceAll("~", "~0").replaceAll("/", "~1")}`;

const kindOf = (value: unknown): string =>
	value === null ? "null" : Array.isArray(value) ? "a list" : typeof value;

/** The value at an object's own key; `constructor` and its like are never found by accident. */
export const own = <T>(map: Readonly<Record<string, T>>, key: string) =>
	Object.hasOwn(map, key) ? map[key] : undefined;

/** Reads single values and collects what is wrong with them. Each read gives the value or, with a fault noted, undefined. */
export class Reader {
	readonly faults: Fault[] = [];
	/** Kinds with a field that could not be read: a name not found among the others is no second fault. */
	readonly halfRead = new Set<Id>();
	/** A kind as a whole could not be read. */
	lostKind = false;

	add(code: FaultCode, path: string, say: string): undefined {
		if (this.faults.length < LIMITS.faults)
			this.faults.push({ code, path, say });
	}

	object(value: unknown, path: string): Raw | undefined {
		if (value !== null && typeof value === "object" && !Array.isArray(value))
			return value as Raw;
		return this.add(
			"wrong_type",
			path,
			`expected an object, got ${kindOf(value)}`,
		);
	}

	/** Every key of `raw` that is not in `known` is a fault. */
	only(raw: Raw, path: string, known: readonly string[]): void {
		for (const key of Object.keys(raw)) {
			if (known.includes(key)) continue;
			const [code, say] = REFUSED.get(key) ?? [
				"unknown_key" as const,
				`there is no such key here; known: ${known.join(", ") || "none"}`,
			];
			this.add(code, step(path, key), say);
		}
	}

	/** The value at a key that has to be there. */
	need<T>(
		raw: Raw,
		path: string,
		key: string,
		read: (value: unknown, path: string) => T | undefined,
	): T | undefined {
		if (Object.hasOwn(raw, key)) return read(raw[key], step(path, key));
		return this.add("missing", step(path, key), `\`${key}\` is required`);
	}

	/** The value at a key that may be left out. */
	may<T>(
		raw: Raw,
		path: string,
		key: string,
		read: (value: unknown, path: string) => T | undefined,
	): T | undefined {
		return Object.hasOwn(raw, key)
			? read(raw[key], step(path, key))
			: undefined;
	}

	text(value: unknown, path: string, max: number): string | undefined {
		if (typeof value !== "string")
			return this.add(
				"wrong_type",
				path,
				`expected text, got ${kindOf(value)}`,
			);
		if (
			value.length > max &&
			(value.length > max * 2 || [...value].length > max)
		)
			return this.add("too_long", path, `at most ${max} characters`);
		if (!value.isWellFormed() || CONTROL.test(value))
			return this.add(
				"bad_text",
				path,
				"holds a control character or half a character",
			);
		if (value.trim() === "")
			return this.add("empty", path, "must not be empty");
		return value;
	}

	number(
		value: unknown,
		path: string,
		limits: { min?: number; max?: number; whole?: true } = {},
	): number | undefined {
		if (typeof value !== "number")
			return this.add(
				"wrong_type",
				path,
				`expected a number, got ${kindOf(value)}`,
			);
		const { min = -LIMITS.number, max = LIMITS.number, whole } = limits;
		if (value >= min && value <= max && (!whole || Number.isInteger(value)))
			return value;
		return this.add(
			"out_of_range",
			path,
			`must be a ${whole ? "whole " : ""}number from ${min} to ${max}`,
		);
	}

	id(
		value: unknown,
		path: string,
		reserved: ReadonlySet<string> = NEVER,
	): Id | undefined {
		if (typeof value !== "string" || !ID.test(value))
			return this.add(
				"bad_id",
				path,
				"an id is a lower-case letter, then at most 31 of a-z, 0-9 and _",
			);
		if (reserved.has(value))
			return this.add(
				"reserved_id",
				path,
				`\`${value}\` has a meaning of its own; pick another id`,
			);
		return value;
	}

	/** A mark that is either there and true, or left out. */
	mark(value: unknown, path: string): true | undefined {
		if (value === true) return true;
		return this.add("wrong_type", path, "write `true` or leave the key out");
	}

	pick<T extends string | number>(
		value: unknown,
		path: string,
		of: readonly T[],
	): T | undefined {
		const found = of.find((one) => one === value);
		if (found !== undefined) return found;
		return this.add("wrong_type", path, `must be one of: ${of.join(", ")}`);
	}

	/**
	 * Items are read even when there are too many, so that one round shows every fault.
	 * `by` is what no two items may share.
	 */
	list<T>(
		value: unknown,
		path: string,
		limits: { min: number; max: number },
		read: (value: unknown, path: string) => T | undefined,
		by?: (item: T) => unknown,
	): T[] | undefined {
		if (!Array.isArray(value))
			return this.add(
				"wrong_type",
				path,
				`expected a list, got ${kindOf(value)}`,
			);
		if (value.length < limits.min)
			this.add("too_few", path, `at least ${limits.min}`);
		if (value.length > limits.max)
			this.add("too_many", path, `at most ${limits.max}`);
		const seen = new Set<unknown>();
		const items: T[] = [];
		for (const [index, one] of value.entries()) {
			const item = read(one, step(path, index));
			if (item === undefined) continue;
			items.push(item);
			const key = by?.(item);
			if (key !== undefined && seen.has(key))
				this.add(
					"duplicate",
					step(path, index),
					`\`${key}\` is already in this list`,
				);
			seen.add(key);
		}
		return items;
	}
}

const NEVER: ReadonlySet<string> = new Set(["constructor"]);
/** For the ids of fields, which share their place with a row's own names. */
export const FIELD_RESERVED = RESERVED_IDS;

class TooLarge extends Error {}
class TooDeep extends Error {}

const sizeFault = "a definition is at most 128 KB of JSON";
const depthFault = `JSON nested deeper than ${LIMITS.jsonDepth}; elements are listed flat in \`els\` and named in \`children\``;

/**
 * A plain copy of whatever was sent, so that the rest reads own keys of plain objects and nothing
 * else. Text and values are counted while copying: a small value whose parts are shared can
 * unfold into an endless one.
 */
export function plainCopy(input: unknown, reader: Reader): Raw | undefined {
	let spent = 0;
	const spend = (cost: number) => {
		spent += cost;
		if (spent > LIMITS.defBytes) throw new TooLarge();
	};
	const copy = (value: unknown, path: string, depth: number): unknown => {
		spend(1);
		if (typeof value === "string") {
			spend(value.length);
			return value;
		}
		if (value === null || typeof value === "number") return value;
		if (typeof value === "boolean") return value;
		if (typeof value !== "object") {
			reader.add("wrong_type", path, `${typeof value} is not JSON`);
			return null;
		}
		if (depth > LIMITS.jsonDepth) throw new TooDeep();
		if (Array.isArray(value)) {
			spend(value.length);
			return Array.from(value, (item, index) =>
				copy(item, step(path, index), depth + 1),
			);
		}
		const out: Raw = {};
		for (const key of Object.keys(value)) {
			spend(key.length);
			const item = (value as Raw)[key];
			if (item === undefined) continue;
			if (key === "__proto__") {
				reader.add("unknown_key", step(path, key), "there is no such key");
				continue;
			}
			out[key] = copy(item, step(path, key), depth + 1);
		}
		return out;
	};
	try {
		if (input === null || typeof input !== "object" || Array.isArray(input))
			return reader.add(
				"not_a_definition",
				"",
				`expected one whole definition as an object, got ${kindOf(input)}; patches are not taken`,
			);
		const out = copy(input, "", 1) as Raw;
		if (new TextEncoder().encode(JSON.stringify(out)).length > LIMITS.defBytes)
			throw new TooLarge();
		return out;
	} catch (cause) {
		if (cause instanceof TooLarge)
			return reader.add("too_large", "", sizeFault);
		if (cause instanceof TooDeep)
			return reader.add("nested_too_deep", "", depthFault);
		// A getter or proxy of the caller's threw: that is no JSON either.
		return reader.add("not_a_definition", "", "the value cannot be read");
	}
}
