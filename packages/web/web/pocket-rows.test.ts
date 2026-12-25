// One change of a text taken back while the person went on with it: certain, or not at all.
import { expect, test } from "bun:test";
import { rowsBefore } from "./lib/pocket-before.ts";
import { newWork, turnText } from "./lib/pocket-rows.ts";

/** `A|B` is two lines. The knight made `after` of `before`, and the person made `now` of that. */
const lines = (rows: string) => rows.replaceAll("|", "\n");
const undo = (before: string, after: string, now: string) => {
	const body = turnText(lines(after), lines(now), lines(before));
	if (body !== undefined) return body.replaceAll("\n", "|");
	const change = { before: lines(before), after: lines(after) };
	return { earlier: rowsBefore([change]).replaceAll("\n", "|") };
};

test("a line the person put back himself is not put in twice, alone or beside another", () => {
	const three = "- [ ] Milk|- [ ] Eggs|- [ ] Tea";
	const both = { earlier: "- [ ] Milk|- [ ] Eggs" };
	for (const his of ["- [ ] Milk", "- [x] Milk", "- [ ] Milk, two"])
		expect(undo(three, "- [ ] Tea", `- [ ] Tea|${his}`)).toEqual(both);
	expect(undo("A|Tea|Tea|B", "A|K|B", "A2|Tea|B")).toEqual({
		earlier: "Tea|Tea",
	});
	// Of two that read the same, the one that stands may be either.
	expect(undo("Tea|Milk|Tea", "Tea|Milk", "Mine|Milk|Tea")).toEqual({
		earlier: "Tea",
	});
	expect(undo("A|B|C", "A|C", "A|B, later|C")).toEqual({ earlier: "B" });
	// "Buy two bottles of milk", and the same with "fresh" in it: words without spaces.
	const milk = "\u8cb7\u5169\u74f6\u725b\u5976";
	const fresh = "\u8cb7\u5169\u74f6\u9bae\u725b\u5976";
	expect(undo(`A|${milk}|B`, "A|B", `A|B|${fresh}`)).toEqual({ earlier: milk });
});

test("a line whose place is no longer plain does not come back", () => {
	expect(undo("A|B|C|D|E|F", "A|C|D|E|F", "D|E|F|A|C")).toEqual({
		earlier: "B",
	});
	const rows = Array.from({ length: 1100 }, (_, n) => `row${n}`);
	const after = rows.toSpliced(500, 1);
	const now = after.with(0, "first").with(-1, "last");
	expect(undo(rows.join("|"), after.join("|"), now.join("|"))).toEqual({
		earlier: "row500",
	});
});

test("a line of the knight's that was moved and written on is not taken as gone", () => {
	expect(undo("A|B", "A|K|B", "A|B|K, later")).toEqual({ earlier: "" });
	expect(undo("A|B|C", "A|---|His|B|C", "A|B|---|C")).toEqual({ earlier: "" });
	// The knight only moved it, and the person took it out.
	expect(undo("A|K|B|C", "A|B|C|K", "A|B|C")).toEqual({ earlier: "K" });
	expect(undo("A|K|B|C", "A|B|C|K", "A|B|C|K, later")).toEqual({
		earlier: "K",
	});
});

test("a tick on an item the knight had reworded is not dropped", () => {
	const before = "- [ ] Milk|- [ ] Ink";
	const after = "- [ ] Milk|- [ ] Black ink";
	expect(undo(before, after, "- [ ] Milk|- [x] Black ink")).toEqual({
		earlier: "- [ ] Ink",
	});
	expect(undo(before, after, "- [x] Milk|- [ ] Black ink")).toBe(
		"- [x] Milk|- [ ] Ink",
	);
});

test("a text that reads as it is to read is done", () => {
	expect(undo("A|B|C|---", "A|---|B|C", "A|B|C|---")).toBe("A|B|C|---");
	expect(undo("A||B", "A|B", "A||B")).toBe("A||B");
});

test("a note nobody touched since comes back to the letter, boxes in a fence too", () => {
	const all = ["- [x] a", "```|- [ ] a|```", "", "||A|||- [X] B||", "a|a|a"];
	for (const before of all)
		for (const after of all) expect(undo(before, after, after)).toBe(before);
});

test("what the person changed elsewhere stays, also where it is much like his line there before", () => {
	const before = "- [ ] Call the bank|- [ ] Call the shop|End";
	const after = "- [ ] Call the shop|End";
	expect(undo(before, after, "- [x] Call the shop|End")).toBe(
		"- [ ] Call the bank|- [x] Call the shop|End",
	);
	expect(undo(before, after, "- [ ] Call the shop today|End")).toBe(
		"- [ ] Call the bank|- [ ] Call the shop today|End",
	);
	expect(undo(before, after, "- [ ] Call the bank|End")).toEqual({
		earlier: "- [ ] Call the bank",
	});
	expect(undo("A|B|C", "A|K|C", "A|K|C, later|D")).toBe("A|B|C, later|D");
	expect(undo("A|B|C", "A|K|L|C", "Mine|A|K|L|C2")).toBe("Mine|A|B|C2");
});

test("all the lines the knight changed are offered, with the blank lines between them", () => {
	expect(undo("A|B|C|D|E", "A|b1|C|D|e1", "A|mine|C|D|e1")).toEqual({
		earlier: "B|E",
	});
	expect(
		undo("B|A dog|D", "New one|B|A wolf|D", "New one, mine|B|A wolf|D"),
	).toEqual({ earlier: "A dog" });
	expect(undo("A||B||C||D", "A||D", "A||mine||D")).toEqual({
		earlier: "B||C",
	});
});

test("one press has a bound on its work, and past it there is no answer", () => {
	const many = (count: number, row: (n: number) => string) =>
		Array.from({ length: count }, (_, n) => row(n));
	const same = many(32_000, () => "a");
	const words = many(4000, (n) => `w${n} x${n}`);
	const bound = newWork().left;
	const cases: [string[], string[], string[]][] = [
		[same, same.slice(16_000), ["b", ...same.slice(16_001), "c"]],
		[same.with(5, "k"), same, same.with(0, "b").with(-1, "c")],
		[words, [], ["mine"]],
		[[...words, "A"], ["A"], ["A", ...many(4000, (n) => `y${n} z${n}`)]],
		[many(3200, (n) => `o${n}`), words, words.with(9, "mine")],
	];
	for (const [before, after, now] of cases) {
		const work = { left: bound };
		const texts = [after, now, before].map((all) => all.join("\n"));
		const [base = "", is = "", goal = ""] = texts;
		expect(turnText(base, is, goal, work)).toBeUndefined();
		expect(work.left).toBeGreaterThanOrEqual(0);
		expect(work.left).toBeLessThanOrEqual(bound);
	}
	// With little left an answer that is plain otherwise is none.
	expect(
		turnText("A\nK\nC", "A\nK\nD", "A\nB\nC", { left: 0 }),
	).toBeUndefined();
	const work = { left: bound };
	const now = "A\nK\nD";
	expect(turnText("A\nK\nC", now, "A\nB\nC", work)).toBe("A\nB\nD");
	expect(work.left).toBeLessThan(bound);
});

test("a line whose words the person wrote into another row does not come back beside them, nor is it gone", () => {
	const three = "- [ ] Milk|- [ ] Eggs|- [ ] Tea";
	expect(
		undo(three, "- [ ] Milk|- [ ] Tea", "- [ ] Milk, eggs|- [ ] Tea"),
	).toEqual({ earlier: "- [ ] Eggs" });
	// Milk, eggs and tea, and then "milk, eggs" in one row.
	const [milk, eggs, tea] = ["\u725b\u5976", "\u96de\u86cb", "\u8336\u8449"];
	expect(
		undo(
			`${milk}|${eggs}|${tea}`,
			`${milk}|${tea}`,
			`${milk}\u3001${eggs}|${tea}`,
		),
	).toEqual({ earlier: eggs });
	const after = "Tea|Rice|Salt|Olive oil|End";
	expect(
		undo("Tea|Rice|Salt|End", after, "Tea and olive oil|Rice|Salt|End"),
	).toEqual({ earlier: "" });
});

test("a line does not come back into another section where the person moved its own", () => {
	const [food, tools] = ["# Food|- Milk", "# Tools|- Nails"];
	expect(
		undo(`${food}|${tools}|- Glue`, `${food}|${tools}`, `${tools}|${food}`),
	).toEqual({ earlier: "- Glue" });
	const left = `${tools}|- Glue`;
	expect(
		undo(`${food}|- Eggs|${left}`, `${food}|${left}`, `${left}|${food}`),
	).toEqual({ earlier: "- Eggs" });
	const written = `${tools}|# Food|- Oat milk`;
	expect(undo(`${food}|- Eggs|${tools}`, `${food}|${tools}`, written)).toEqual({
		earlier: "- Eggs",
	});
	// Another section may go where it likes.
	const books = "# Books|- Atlas";
	expect(
		undo(
			`${food}|- Eggs|${tools}|${books}`,
			`${food}|${tools}|${books}`,
			`${books}|${food}|${tools}`,
		),
	).toBe(`${books}|${food}|- Eggs|${tools}`);
});

test("ticks and a line put below stand in the way of no undo, however many", () => {
	const row = (text: string, on: unknown) => `- [${on ? "x" : " "}] ${text}`;
	const items = ["Flour", "Yeast", "Leeks", "Soap"];
	for (const at of [0, 1, 2, 3, 4]) {
		const goals = [items.toSpliced(at, 0, "Rice"), items.with(at % 4, "Rice")];
		for (const after of [...goals, items.toSpliced(at % 4, 1)])
			for (let ticks = 0; ticks < 2 ** after.length; ticks += 1)
				for (const more of [[], ["- [ ] Honey"]]) {
					const ticked = after.filter((_, n) => ticks & (2 ** n));
					// What the knight wrote, once ticked, is the person's as well.
					if (ticked.includes("Rice")) continue;
					const all = (list: string[]) =>
						list.map((text) => row(text, ticked.includes(text)));
					const answer = undo(
						items.map((text) => row(text, false)).join("|"),
						after.map((text) => row(text, false)).join("|"),
						[...all(after), ...more].join("|"),
					);
					// Which of the two comes first at the end nobody can tell.
					if (after.length < 4 && at % 4 === 3 && more.length)
						expect(answer).toEqual({ earlier: "- [ ] Soap" });
					else expect(answer).toBe([...all(items), ...more].join("|"));
				}
	}
});

test("a new line of the same pattern elsewhere is not taken for the knight's, which still stands", () => {
	const cases = [
		["- [ ] Pay the rent|End", "- [ ] Call the bank", "- [ ] Call the shop"],
		// "Call mum" and "call dad"; then two lines of a diary, a meeting and the dentist.
		[
			"A|B",
			"- [ ] \u6253\u96fb\u8a71\u7d66\u5abd\u5abd",
			"- [ ] \u6253\u96fb\u8a71\u7d66\u7238\u7238",
		],
		["A|B", "12/24 10:00 \u958b\u6703", "12/24 14:00 \u770b\u7259\u91ab"],
	];
	for (const [before = "", added, mine] of cases) {
		const after = `${added}|${before}`;
		expect(undo(before, after, `${after}|${mine}`)).toBe(`${before}|${mine}`);
	}
	// Nor for the one he worded otherwise.
	expect(
		undo(
			"Call mum|A|B",
			"Call the bank|A|B",
			"Call the bank|A|B|Call the shop",
		),
	).toBe("Call mum|A|B|Call the shop");
});

test("a line the person took out stays out, also where the knight had moved and reworded it", () => {
	const before = "Call the shop|Mum|Rent";
	expect(undo(before, "Mum|Rent|Call the shop now", "Mum|Rent")).toEqual({
		earlier: "Call the shop",
	});
});

test("a line the knight put another in place of does not come back beside what the person made of it since", () => {
	// Milk, eggs, bread and tea, and then "ten eggs".
	const words = [
		["Milk", "Eggs", "Bread", "Tea", "Eggs, 12"],
		[
			"\u725b\u5976",
			"\u96de\u86cb",
			"\u9eb5\u5305",
			"\u8336\u8449",
			"\u96de\u86cb\u5341\u9846",
		],
	].map((all) => all.map((word) => `- [ ] ${word}`));
	for (const [milk = "", eggs = "", bread, tea, more] of words) {
		const after = `${milk}|${bread}|${tea}`;
		const before = `${milk}|${eggs}|${tea}`;
		expect(undo(before, after, `${after}|${more}`)).toEqual({ earlier: eggs });
		expect(undo(before, after, `${after}|- [ ] Honey`)).toBe(
			`${before}|- [ ] Honey`,
		);
	}
});

test("a line does not come back into another section where the person moved its own and wrote on it", () => {
	const [food, tools, books] = ["# Food|- Milk", "# Tools|- Nails", "# Books"];
	expect(
		undo(
			`${food}|- Eggs|${tools}|${books}|- Atlas`,
			`${food}|${tools}|${books}|- Atlas`,
			`${books}|- Atlas|${tools}|${food}, two`,
		),
	).toEqual({ earlier: "- Eggs" });
	// The heading alone stands below, written on.
	expect(
		undo(
			`${food}|${tools}|${books}`,
			`${food}|# Tools|${books}`,
			`${food}|${books}|# Tools, two`,
		),
	).toEqual({ earlier: "- Nails" });
	// Written on where it stands it still tells the place, also with a line like it elsewhere.
	expect(
		undo(
			`${food}|- Eggs|${tools}`,
			`${food}|${tools}`,
			`${food}, two|${tools}|- Milk jug`,
		),
	).toBe(`${food}, two|- Eggs|${tools}|- Milk jug`);
});

/** What is offered after some acts, each `[before, after]`. */
const offered = (...acts: [string, string][]) =>
	rowsBefore(
		acts.map(([before, after]) => ({
			before: lines(before),
			after: lines(after),
		})),
	).replaceAll("\n", "|");

test("what the person wrote between two of the knight's changes is offered where the second took it", () => {
	const added: [string, string] = ["A|B", "A|B|K"];
	expect(offered(added, ["A|Mine|B|K", "A|B|K"])).toBe("Mine");
	expect(offered(added, ["A|Mine||Two|B|K", "A|K"])).toBe("Mine||Two|B");
	expect(offered(added, ["Mine|A|B|K", "Yours|A|B|K"])).toBe("Mine");
	// Written on, or moved: as it stood when the knight came to it.
	expect(offered(added, ["A|B, later|K", "A|K"])).toBe("B, later");
	expect(offered(added, ["B|A|K", "A|K"])).toBe("B");
	expect(offered(["A|B", "A|b1"], ["A|b1, mine", "A|b2"])).toBe("B|b1, mine");
	// Put back by the person, and taken out once more: it is one line.
	expect(offered(["A|B|C", "A|C"], ["A|B|C", "A|C"])).toBe("B");
	expect(offered(["A|B|C", "A|b1|C"], ["A|B|C", "A|C"])).toBe("B");
	// What still stands is not offered, nor is a line of the knight's, moved or ticked.
	expect(offered(added, ["A|Mine|B|K", "A|Mine|b1|K"])).toBe("B");
	expect(offered(added, ["K|A|B", "A|B"])).toBe("");
	expect(offered(["A", "A|- [ ] K"], ["Mine|- [x] K|A", "Mine|A"])).toBe("");
	expect(offered(["A|B", "- [ ] K|B"], ["A|- [x] K|B", "A|B"])).toBe("A");
	// Nor is one line offered twice, where the knight's stood in its place.
	expect(offered(["A", "- [ ] K"], ["- [x] K|A", "- [x] K|L"])).toBe("A");
});
