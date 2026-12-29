import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TaskLedgerError } from "./ledger.ts";
import {
	advance,
	type CardEvent,
	type CardState,
	phase,
	statusFlow,
} from "./status-flow.ts";

const root = join(import.meta.dir, "../../../..");

test("the card chart follows every registered transition", () => {
	const chart = [
		"stateDiagram-v2",
		...statusFlow.map((rule) => {
			const { from, event, to } = rule;
			const guard =
				event === "exit"
					? `verified runner exit, current lease, only for ${rule.replace.join(", ")}`
					: event === "availability"
						? `only for ${rule.replace.join(", ")}. Always revoke lease`
						: event === "approvals"
							? "settled managed wait, no live lease"
							: event === "update" || event === "finish"
								? "current lease, newer sequence"
								: "manager";
			return `    ${from === "absent" ? "[*]" : from} --> ${phase(to)}: ${event} as ${to} (${guard})`;
		}),
		"",
	];
	expect(readFileSync(join(import.meta.dir, "status-flow.mmd"), "utf8")).toBe(
		chart.join("\n"),
	);
});

test("only the exact active lease can exit; no synthetic progress sequence is needed", () => {
	const event = { kind: "exit", lease: "run" } as const;
	const running = {
		status: "running",
		lease: "run",
		last_sequence: String(Number.MAX_SAFE_INTEGER),
	} as const;
	expect(advance(running, event)).toMatchObject({
		status: "stopped",
		lease: null,
		move: false,
		changed: true,
	});
	for (const lease of [null, "next"])
		expect(advance({ ...running, lease }, event)).toBeUndefined();
	for (const status of ["waiting", "blocked", "idle", "stopped"] as const)
		expect(advance({ ...running, status }, event)).toBeUndefined();
});

test("only an idle or waiting settlement can track the remaining approvals", () => {
	for (const status of ["idle", "waiting"] as const) {
		const prior = { status, lease: null, last_sequence: "2" };
		const event = {
			kind: "approvals",
			status: status === "waiting" ? "idle" : "waiting",
		} as const;
		expect(advance(prior, event)).toMatchObject({
			status: event.status,
			lease: null,
			changed: true,
		});
		expect(advance({ ...prior, lease: "next" }, event)).toBeUndefined();
		expect(advance({ ...prior, status: "blocked" }, event)).toBeUndefined();
	}
});

test("only project writes ledger_status_cards", () => {
	const writers = [];
	for (const file of new Bun.Glob("{src,packages}/**/*.ts").scanSync({
		cwd: root,
	})) {
		// Fixtures are not published. Deleting a task for good is no change of it.
		if (/\btest|\/node_modules\/|task-purge/.test(file)) continue;
		const source = readFileSync(join(root, file), "utf8");
		for (const match of source.matchAll(
			/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO)\s+"?ledger_status_cards\b/gi,
		)) {
			const functions = source
				.slice(0, match.index)
				.matchAll(/function\s+(\w+)\(/g);
			writers.push([file, [...functions].at(-1)?.[1]]);
		}
	}
	expect(writers).toEqual([
		["src/core/modules/task-ledger/status-store.ts", "project"],
	]);
});

test("every unregistered event and state pair is rejected without changing the record", () => {
	const states: (CardState | undefined)[] = [
		undefined,
		...statusFlow.map(({ to }) => ({
			status: to,
			lease: phase(to) === "open" ? "run" : null,
			last_sequence: "1",
		})),
	];
	const events: CardEvent[] = statusFlow.map((rule) => {
		switch (rule.event) {
			case "start":
				return { kind: rule.event, lease: "next" };
			case "approvals":
				return { kind: rule.event, status: rule.to };
			case "exit":
				return { kind: rule.event, lease: "run" };
			case "update":
				return { kind: rule.event, lease: "run", status: rule.to, sequence: 2 };
			case "finish":
				return { kind: rule.event, lease: "run", status: rule.to, sequence: 2 };
			default:
				return { kind: rule.event };
		}
	});
	for (const state of states)
		for (const event of events) {
			if (
				statusFlow.some(
					(rule) =>
						rule.from === phase(state?.status) &&
						rule.event === event.kind &&
						(!("status" in event) || rule.to === event.status),
				)
			)
				continue;
			const before = structuredClone(state);
			expect(() => advance(state, event)).toThrow(TaskLedgerError);
			expect(state).toEqual(before);
		}
});
