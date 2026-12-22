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
		"He [-goes][+went] to the[- old] house.",
	);
	// "Let the old captain appear once more." becomes "... come back with the key, ..."
	expect(
		parts(
			"\u8b93\u820a\u8239\u9577\u518d\u51fa\u73fe\u4e00\u6b21\u3002",
			"\u8b93\u820a\u8239\u9577\u5e36\u8457\u623f\u9593\u7684\u9470\u5319\u56de\u4f86\uff0c\u4f46\u4ed6\u4e0d\u8a18\u5f97\u81ea\u5df1\u9396\u904e\u9580\u3002",
		),
	).toBe(
		"\u8b93\u820a\u8239\u9577[-\u518d\u51fa\u73fe\u4e00\u6b21][+\u5e36\u8457\u623f\u9593\u7684\u9470\u5319\u56de\u4f86\uff0c\u4f46\u4ed6\u4e0d\u8a18\u5f97\u81ea\u5df1\u9396\u904e\u9580]\u3002",
	);
	// One character that happens to stand in both does not cut a change in two.
	expect(
		parts(
			"\u660e\u5929\u7684\u6703\u8b70\u5728\u65e9\u4e0a",
			"\u5f8c\u5929\u7684\u805a\u6703\u5728\u665a\u4e0a",
		),
	).toBe(
		"[-\u660e][+\u5f8c]\u5929\u7684[-\u6703\u8b70\u5728\u65e9][+\u805a\u6703\u5728\u665a]\u4e0a",
	);
	expect(parts("\u8cb7 iPhone\u624b\u6a5f", "\u8cb7 Pixel\u624b\u6a5f")).toBe(
		"\u8cb7 [-iPhone][+Pixel]\u624b\u6a5f",
	);
	// What stands before the text of an item, and the end of a line, are not shown.
	expect(parts("- [ ] milk\r", "- [ ] oat milk\r")).toBe("[+oat ]milk");
	expect(parts("same", "same")).toBe("same");
});
