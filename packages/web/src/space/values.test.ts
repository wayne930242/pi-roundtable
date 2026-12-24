import { describe, expect, test } from "bun:test";
import type { Kind, Vals } from "./types.ts";
import { type Given, valuesOf } from "./values.ts";

const kind: Kind = {
	id: "walk",
	name: "Walk",
	show: "{km}",
	fields: [
		{
			id: "km",
			name: "Distance",
			type: "number",
			min: 0.5,
			max: 40,
			step: 0.1,
		},
		{ id: "way", name: "Way", type: "choice", choices: ["hill", "river"] },
		{ id: "with", name: "With", type: "text" },
		{ id: "rain", name: "Rain", type: "check" },
		{ id: "steps", name: "Steps", type: "number", optional: true },
		{ id: "shoes", name: "Shoes", type: "text", optional: true, retired: true },
	],
};
const whole = { km: 3.2, way: "hill", with: "Ada" };
const add = (given: Given) => valuesOf(kind, given);
const faults = (given: Given, before?: Vals) => {
	const read = valuesOf(kind, given, before);
	return typeof read === "object" && "fields" in read ? read.fields : read;
};

describe("the values of a new record", () => {
	test("are kept as they were typed", () => {
		expect(add({ ...whole, rain: true, steps: 0 })).toEqual({
			vals: { ...whole, rain: true, steps: 0 },
		});
	});

	test("are taken at each limit and refused one step past it", () => {
		for (const km of [0.5, 0.6, 0.7, 12.3, 39.9, 40])
			expect(add({ ...whole, km })).toHaveProperty("vals.km", km);
		expect(faults({ ...whole, km: 0.4 })).toEqual({ km: "too_small" });
		expect(faults({ ...whole, km: 40.1 })).toEqual({ km: "too_large" });
		expect(faults({ ...whole, km: 3.25 })).toEqual({ km: "off_step" });
		for (const steps of [1e12, -1e12, 0.123])
			expect(add({ ...whole, steps })).toHaveProperty("vals.steps", steps);
		expect(faults({ ...whole, steps: 1e12 + 1 })).toEqual({
			steps: "too_large",
		});
		expect(faults({ ...whole, steps: -1e12 - 1 })).toEqual({
			steps: "too_small",
		});
	});

	test("have the type of their field", () => {
		expect(faults({ km: "3", way: 1, with: true, rain: "yes" })).toEqual({
			km: "wrong_type",
			way: "wrong_type",
			with: "wrong_type",
			rain: "wrong_type",
		});
		expect(faults({ ...whole, km: Number.NaN })).toEqual({ km: "wrong_type" });
		expect(faults({ ...whole, with: ["Ada"] })).toEqual({ with: "wrong_type" });
		expect(faults({ ...whole, way: "sea" })).toEqual({ way: "no_choice" });
		expect(faults({ ...whole, with: "a\0b" })).toEqual({ with: "bad_text" });
		expect(faults({ ...whole, with: "\ud800" })).toEqual({ with: "bad_text" });
	});

	test("are all there, but for optional ones and an unticked check", () => {
		expect(faults({})).toEqual({
			km: "missing",
			way: "missing",
			with: "missing",
		});
		expect(faults({ ...whole, with: "  \n" })).toEqual({ with: "missing" });
		expect(add({ ...whole, steps: null, rain: null })).toEqual({ vals: whole });
	});

	test("name fields in use and no others", () => {
		for (const name of ["shoes", "speed", "constructor", "__proto__"])
			expect(
				add(JSON.parse(`{"km":1,"way":"hill","with":"Ada","${name}":"x"}`)),
			).toBe("changed");
	});
});

describe("a change of a record", () => {
	const before: Vals = { ...whole, steps: 900, shoes: "old" };

	test("touches what it names and keeps the rest, a retired field too", () => {
		expect(valuesOf(kind, { km: 4 }, before)).toEqual({
			vals: { ...before, km: 4 },
		});
		expect(valuesOf(kind, { steps: null }, before)).toEqual({
			vals: { ...whole, shoes: "old" },
		});
		expect(faults({ with: "" }, before)).toEqual({ with: "missing" });
	});

	test("asks nothing of a value that stays, for an older version let it in", () => {
		const old: Vals = { km: 99.99, with: "Ada" };
		expect(valuesOf(kind, { km: 99.99, with: "Bob" }, old)).toEqual({
			vals: { km: 99.99, with: "Bob" },
		});
		expect(faults({ km: 98 }, old)).toEqual({ km: "too_large" });
	});
});
