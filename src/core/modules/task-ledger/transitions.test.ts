import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { transitions } from "./transitions.ts";

const root = join(import.meta.dir, "../../../..");

test("the state chart follows the registered transitions", () => {
	const chart = [
		"stateDiagram-v2",
		"    [*] --> open: create (manager)",
		...transitions.map(
			({ from, to, event, allow }) =>
				`    ${from} --> ${to}: ${event} (${allow === "assigned" ? "manager or assigned session" : allow})`,
		),
		"",
	];
	expect(readFileSync(join(import.meta.dir, "transitions.mmd"), "utf8")).toBe(
		chart.join("\n"),
	);
});

test("only applyChange updates ledger_tasks", () => {
	const writers = [];
	for (const file of new Bun.Glob("{src,packages}/**/*.ts").scanSync({
		cwd: root,
	})) {
		if (file.endsWith(".test.ts") || file.includes("/node_modules/")) continue;
		const source = readFileSync(join(root, file), "utf8");
		for (const match of source.matchAll(/\bUPDATE\s+"?ledger_tasks\b/gi)) {
			const functions = source
				.slice(0, match.index)
				.matchAll(/function\s+(\w+)\(/g);
			writers.push([file, [...functions].at(-1)?.[1]]);
		}
	}
	expect(writers).toEqual([
		["src/core/modules/task-ledger/commands.ts", "applyChange"],
	]);
});
