import { expect, test } from "bun:test";
import { previewRows } from "../src/pocket/preview.ts";

test("a preview shows no markup, no source of a block and no English marker", () => {
	const { rows, left } = previewRows(
		[
			"> [!NOTE]",
			"> Mind the [door](https://example.com/a)",
			"```mermaid",
			"flowchart LR",
			"  A --> B",
			"```",
			"",
			"---",
			"| a | b |",
			"|---|---|",
			"https://www.example.com/some/long/path?x=1",
			"1. [x] first",
			...Array.from({ length: 12 }, (_, n) => `- [ ] item ${n}`),
		].join("\n"),
	);
	expect(rows.slice(0, 5)).toEqual([
		{ kind: "text", text: "Mind the door" },
		{ kind: "block" },
		{ kind: "text", text: "a b" },
		{ kind: "text", text: "example.com/…" },
		{ kind: "check", text: "first", done: true },
	]);
	expect(left).toBeGreaterThan(0);
	expect(rows.length + left).toBe(17);
});
