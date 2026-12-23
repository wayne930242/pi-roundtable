// One change of a text taken back while the person went on with it: certain, or not at all.
import { expect, test } from "bun:test";
import { newWork, turnText } from "./lib/pocket-rows.ts";

/** `A|B` is two lines. The knight made `after` of `before`, and the person made `now` of that. */
const lines = (rows: string) => rows.replaceAll("|", "\n");
const undo = (before: string, after: string, now: string) => {
	const { body, earlier } = turnText(lines(after), lines(now), lines(before));
	return body === undefined
		? { earlier: earlier?.replaceAll("\n", "|") }
		: body.replaceAll("\n", "|");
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

test("only the lines that clash are offered, with the blank lines between them", () => {
	expect(undo("A|B|C|D|E", "A|b1|C|D|e1", "A|mine|C|D|e1")).toEqual({
		earlier: "B",
	});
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
		expect(turnText(base, is, goal, work).body).toBeUndefined();
		expect(work.left).toBeGreaterThanOrEqual(0);
		expect(work.left).toBeLessThanOrEqual(bound);
	}
	// With little left an answer that is plain otherwise is none.
	expect(
		turnText("A\nK\nC", "A\nK\nD", "A\nB\nC", { left: 0 }).body,
	).toBeUndefined();
	const work = { left: bound };
	const now = "A\nK\nD";
	expect(turnText("A\nK\nC", now, "A\nB\nC", work).body).toBe("A\nB\nD");
	expect(work.left).toBeLessThan(bound);
});
