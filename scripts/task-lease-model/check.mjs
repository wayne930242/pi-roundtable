import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cases, config, rules } from "./cases.mjs";

const tool = process.env.STATECHART ?? join(homedir(), ".agents/skills/statechart/scripts/statechart");
const start = performance.now();
const root = mkdtempSync("/tmp/task-lease-model-");

function run(test) {
	const file = `${test.name}.cfg`;
	writeFileSync(join(root, file), config(test));
	const result = spawnSync(tool, ["TaskLease.tla", "--config", file, "--view", "view.mjs", "--out", test.name], {
		cwd: root,
		encoding: "utf8",
		timeout: 90000,
		env: { ...process.env, TMPDIR: root },
	});
	if (result.error) throw result.error;
	ok(result.status === 0 || result.status === 1, `${result.status}: ${result.stderr}\n${result.stdout}`);
	const report = readFileSync(join(root, test.name, "report.md"), "utf8");
	console.log(`${test.name}: ${report}`);
	ok(!/Rules not checked|TLC stopped|no state that satisfies|outside the constraints/.test(report));
	const broken = Array.from(report.matchAll(/^## (\w+) breaks$/gm), (m) => m[1]);
	const held = report.match(/^## Rules that hold\n(.+)$/m)?.[1].split(", ") ?? [];
	deepStrictEqual([...held, ...broken].sort(), [...rules].sort());
	equal(result.status, broken.length ? 1 : 0);
	return broken;
}

let failed = false;
try {
	for (const file of ["view.mjs", "TaskLease.tla"])
		copyFileSync(join(import.meta.dirname, file), join(root, file));
	for (const test of cases) {
		const broken = run(test);
		if (broken.length) failed = true;
	}
} catch (error) {
	console.error(error);
	failed = true;
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log(`${failed ? "GATE-FAILED" : "GATE-OK"} after ${((performance.now() - start) / 1000).toFixed(1)}s`);
if (failed) process.exitCode = 1;
