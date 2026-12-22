import { expect, test } from "bun:test";
import { changeParts } from "./lib/pocket-diff.ts";

test("the difference is by words, and by characters in Chinese, in pieces that can be read", () => {
	const parts = (before: string, after: string) =>
		changeParts(before, after)
			.map(({ kind, text }) =>
				kind === "same" ? text : kind === "cut" ? `[-${text}]` : `[+${text}]`,
			)
			.join("");
	expect(parts("He goes to the old house.", "He went to the house.")).toBe(
		"He [-goes][+went] to the [-old ]house.",
	);
	expect(
		parts(
			"讓舊船長再出現一次。",
			"讓舊船長帶著房間的鑰匙回來，但他不記得自己鎖過門。",
		),
	).toBe(
		"讓舊船長[-再出現一次][+帶著房間的鑰匙回來，但他不記得自己鎖過門]。",
	);
	// One character that happens to stand in both does not cut a change in two.
	expect(parts("明天的會議在早上", "後天的聚會在晚上")).toBe(
		"[-明][+後]天的[-會議][+聚會]在[-早][+晚]上",
	);
	expect(parts("買 iPhone手機", "買 Pixel手機")).toBe(
		"買 [-iPhone][+Pixel]手機",
	);
	// What stands before the text of an item, and the end of a line, are not shown.
	expect(parts("- [ ] milk\r", "- [ ] oat milk\r")).toBe("[+oat ]milk");
	expect(parts("same", "same")).toBe("same");
});
