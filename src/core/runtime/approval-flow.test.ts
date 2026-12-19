import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
	type ApprovalEvent,
	nextPhase,
	type Phase,
	transitions,
} from "./approval-flow.ts";

const root = resolve(import.meta.dir, "../..");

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

test("the operation store alone writes a transition", () => {
	const writers: string[] = [];
	for (const path of new Bun.Glob("**/*.ts").scanSync(root)) {
		if (path.endsWith(".test.ts")) continue;
		const source = readFileSync(resolve(root, path), "utf8");
		for (const _ of source.matchAll(/\bupdate\s+approval_operations\b/gi))
			writers.push(path);
	}
	expect(writers).toEqual(["core/runtime/approval-operation-store.ts"]);
});
