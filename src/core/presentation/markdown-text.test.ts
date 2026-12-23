import { expect, test } from "bun:test";
import { plainLine, shorten } from "./markdown-text.ts";

test("a short text keeps its words, and a long one ends in an ellipsis within the limit", () => {
	expect(shorten("Numbers", 7)).toBe("Numbers");
	expect(shorten("Numbers again", 8)).toBe("Numbers…");
	expect(shorten("ab cd", 4)).toBe("ab…");
});

test("a cut never splits what reads as one character", () => {
	const family = "👨‍👩‍👧";
	const flag = "🇹🇼";
	const accent = "é";
	for (const whole of [family, flag, accent, "𠮷"]) {
		expect(shorten(whole.repeat(3), 3)).toBe(whole.repeat(3));
		expect(shorten(whole.repeat(4), 3)).toBe(`${whole.repeat(2)}…`);
	}
});

test("nothing in a line of plain text formats, links or mentions", () => {
	expect(plainLine("**[a](b)** `c` <@1> &lt;")).toBe(
		"\\*\\*\\[a\\](b)\\*\\* \\`c\\` \\<@1\\> \\&lt;",
	);
	expect(plainLine("see https://a.example or WWW.a.example")).toBe(
		"see https:\u200b//a.example or WWW\u200b.a.example",
	);
	expect(plainLine("_www.a.example")).toBe("\\_www\u200b.a.example");
	expect(plainLine("@everyone\nnow")).toBe("@\u200beveryone now");
	expect(plainLine("Numbers, Q3 (draft)")).toBe("Numbers, Q3 (draft)");
});
