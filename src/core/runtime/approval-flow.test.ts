import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
	type ApprovalEvent,
	nextPhase,
	type Phase,
	transitions,
} from "./approval-flow.ts";

const root = resolve(import.meta.dir, "../../..");

test("the transition diagram records every edge and terminal", () => {
	const lines = ["stateDiagram-v2", "    [*] --> open"];
	for (const [phase, edges] of Object.entries(transitions)) {
		for (const [event, to] of Object.entries(edges))
			lines.push(`    ${phase} --> ${to}: ${event}`);
		if (!Object.keys(edges).length) lines.push(`    ${phase} --> [*]`);
	}
	expect(
		readFileSync(resolve(import.meta.dir, "approval-flow.mmd"), "utf8"),
	).toBe(`${lines.join("\n")}\n`);
});

test("every unregistered phase/event pair leaves the operation unchanged", () => {
	const events = new Set(
		Object.values(transitions).flatMap((edges) => Object.keys(edges)),
	);
	for (const [phase, edges] of Object.entries(transitions)) {
		for (const event of events) {
			if (Object.hasOwn(edges, event)) continue;
			const next = nextPhase(phase as Phase, event as ApprovalEvent);
			expect(next).toBeUndefined();
		}
	}
});

test("only the operation store creates and transitions approvals", () => {
	const writers = [];
	for (const path of new Bun.Glob("{src,packages}/**/*.ts").scanSync(root)) {
		// Fixtures are not published. Deleting an ended conversation takes its settled approvals along.
		if (/\btest|\/node_modules\/|ended-rooms/.test(path)) continue;
		const source = readFileSync(resolve(root, path), "utf8");
		for (const match of source.matchAll(
			/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO)\s+"?approval_operations\b/gi,
		)) {
			const methods = source
				.slice(0, match.index)
				.matchAll(/async\s+(#?\w+)\(/g);
			writers.push([path, [...methods].at(-1)?.[1], match[1]?.toUpperCase()]);
		}
	}
	const store = "src/core/runtime/approval-operation-store.ts";
	expect(writers).toEqual([
		[store, "#insert", "INSERT INTO"],
		[store, "#apply", "UPDATE"],
	]);
});
