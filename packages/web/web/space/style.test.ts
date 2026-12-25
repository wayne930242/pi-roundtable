// The Spaces have a stylesheet for each of their areas, and all of them are on the page at once: a
// name that two of them use for two things dresses either as both.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const FILES = [
	"space",
	"space-parts",
	"space-builder",
	"space-share",
	"space-custom",
];
/** One thing each, to which a second file adds something of its own; every other name is one file's. */
const ADDED_TO: Record<string, string> = {
	"space-archived":
		"the line under the books is a button where they are listed",
	"space-first": "the box for his first words stands in it",
	"space-head": "the button that opens the Helper stands in it",
	"space-main": "folds that follow each other close up in the column",
	"space-side": "the same in the other column",
};

const source = (file: string) =>
	readFileSync(new URL(`../styles/${file}.css`, import.meta.url), "utf8");

/** Text cut where one of these stands outside of any bracket. */
function cut(text: string, at: RegExp): string[] {
	const pieces = [""];
	let depth = 0;
	for (const sign of text) {
		if ("([".includes(sign)) depth += 1;
		if (")]".includes(sign)) depth -= 1;
		if (!depth && at.test(sign)) pieces.push("");
		else pieces[pieces.length - 1] += sign;
	}
	return pieces.map((piece) => piece.trim()).filter(Boolean);
}
/** The names a file's rules begin with, whatever look or width of the page stands before them. */
function blocks(css: string): Set<string> {
	const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const names = [...plain.matchAll(/([^{};]+)\{/g)]
		.map(([, selector = ""]) => selector.trim())
		.filter((selector) => !selector.startsWith("@"))
		.flatMap((selector) => cut(selector, /,/))
		.flatMap((selector) => {
			const first = cut(selector, /[\s>+~]/).find(
				(piece) => !/^\[data-[^\]]*\]$/.test(piece),
			);
			return first?.match(/\.space-[\w-]+/g) ?? [];
		});
	return new Set(names.map((name) => name.slice(1)));
}

test("no name of the Spaces is a block of its own in two of their stylesheets, unless it is one thing", () => {
	const homes = new Map<string, string[]>();
	for (const file of FILES)
		for (const name of blocks(source(file)))
			homes.set(name, [...(homes.get(name) ?? []), file]);
	expect(homes.size).toBeGreaterThan(80);
	const twice = [...homes].filter(([, files]) => files.length > 1);
	// What is no longer in two files goes from the list as well.
	expect(Object.fromEntries(twice)).toEqual(
		Object.fromEntries(
			Object.keys(ADDED_TO).map((name) => [name, homes.get(name) ?? []]),
		),
	);
});

test("on a phone a note of a table has three lines at most, until it is opened", () => {
	const narrow = source("space-parts")
		.split("@container (max-width: 560px)")
		.slice(1)
		.map((rest) => rest.slice(0, rest.indexOf("\n}")))
		.join("\n");
	expect(narrow).toMatch(
		/\.space-note:not\(\[data-open\]\)\s*\{[^}]*-webkit-line-clamp: 3;/,
	);
});
