import { expect, test } from "bun:test";
import { follow, paragraphs, replaced } from "./paragraphs.ts";

const moved = (from: string[], to: string[]) => [
	...follow(from.join("\n"), to.join("\n")),
];

test("identical paragraphs keep their own places through edits around them", () => {
	const from = ["x", "a", "x", "b", "x"];
	expect(moved(from, ["x", "a", "y", "b", "x"])).toEqual([
		[0, 0],
		[1, 1],
		[4, 4],
		[3, 3],
	]);
	expect(new Map(moved(from, ["a", "x", "b", "x"]))).toEqual(
		new Map([
			[1, 0],
			[2, 1],
			[3, 2],
			[4, 3],
		]),
	);
	expect(new Map(moved(from, ["y", "a", "new", "x", "c", "x"]))).toEqual(
		new Map([
			[1, 1],
			[2, 3],
			[4, 5],
		]),
	);
});

test("any two texts: a followed paragraph is unchanged, in order, and never shared", () => {
	let seed = 7;
	const random = (n: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % n;
	};
	const text = () => Array.from({ length: random(9) }, () => "abc "[random(4)]);
	for (let round = 0; round < 3000; round++) {
		const from = text().join("\n");
		const to = text().join("\n");
		const pairs = [...follow(from, to)].sort(([a], [b]) => a - b);
		let last = -1;
		for (const [a, b] of pairs) {
			expect(paragraphs(to)[b]).toBe(paragraphs(from)[a] as string);
			expect(b).toBeGreaterThan(last);
			last = b;
		}
	}
});

test("a paragraph of distinct texts is lost only when it was edited or removed", () => {
	const from = Array.from({ length: 60 }, (_, i) => `line ${i}`);
	const to = from.flatMap((line, i) =>
		i % 7 === 0 ? ["above", line] : i % 5 === 0 ? [`${line}!`] : [line],
	);
	const kept = follow(from.join("\n"), to.join("\n"));
	from.forEach((line, i) => {
		const at = kept.get(i);
		expect(at === undefined ? undefined : to[at]).toBe(
			i % 7 !== 0 && i % 5 === 0 ? undefined : line,
		);
	});
});

test("a whole rewrite of a very long note is not compared line by line", () => {
	const long = (word: string) => Array(20_000).fill(word).join("\n");
	expect(follow(long("a"), long("b")).size).toBe(0);
	expect(follow(`${long("a")}\nend`, `${long("b")}\nend`).size).toBe(1);
});

test("replacing touches one paragraph, and only while it reads as before", () => {
	const body = "same\r\n\nsame\n\t ";
	expect(replaced(body, { at: 2, before: "same", after: "new" })).toBe(
		"same\r\n\nnew\n\t ",
	);
	expect(
		replaced(body, { at: 0, before: "same", after: "new" }),
	).toBeUndefined();
	expect(replaced(body, { at: 9, before: "", after: "x" })).toBeUndefined();
});
