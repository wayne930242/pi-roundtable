import { deepStrictEqual, equal, match, ok } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cases, config, invariants, rules } from "./cases.mjs";

const tool =
	process.env.STATECHART ??
	join(homedir(), ".agents/skills/statechart/scripts/statechart");
const update = process.argv[2] === "--write";
const start = performance.now();
const root = mkdtempSync("/tmp/task-lease-model-");
const read = (path) => readFileSync(path, "utf8");

function snapshot(test, cfg, report, chart) {
	const dir = join(import.meta.dirname, "checks", test.name);
	if (update) mkdirSync(dir, { recursive: true });
	for (const [file, text] of [
		["TaskLease.cfg", cfg],
		["report.md", report],
		["chart.mmd", chart],
	]) {
		const path = join(dir, file);
		if (update && text !== undefined) writeFileSync(path, text);
		else if (text === undefined)
			ok(!existsSync(path), `Unexpected chart: ${path}`);
		else equal(read(path), text, `Stale snapshot: ${path}`);
	}
}

function run(test) {
	const file = `${test.name}.cfg`;
	const cfg = config(test);
	writeFileSync(join(root, file), cfg);
	const result = spawnSync(
		tool,
		[
			"TaskLease.tla",
			"--config",
			file,
			"--view",
			"view.mjs",
			"--out",
			test.name,
		],
		{
			cwd: root,
			encoding: "utf8",
			timeout: 90000,
			env: { ...process.env, TMPDIR: root },
		},
	);
	if (result.error) throw result.error;
	ok(
		result.status === 0 || result.status === 1,
		`${result.status}: ${result.stderr}\n${result.stdout}`,
	);
	const report = read(join(root, test.name, "report.md"));
	const chartFile = join(root, test.name, "chart.mmd");
	const chart = existsSync(chartFile) ? read(chartFile) : undefined;
	ok(
		!/Rules not checked|TLC stopped|no state that satisfies|outside the constraints/.test(
			report,
		),
		report,
	);
	match(report, /^TLC reached [1-9][\d,]* states/m);
	if (test.name === "small" || test.broken.length)
		ok(chart, `Missing chart: ${test.name}`);
	const broken = Array.from(
		report.matchAll(/^## (\w+) breaks\nThe shortest path has (\d+) steps?:/gm),
		(m) => m[1],
	);
	const held =
		report.match(/^## Rules that hold\n(.+)$/m)?.[1].split(", ") ?? [];
	deepStrictEqual([...held, ...broken].sort(), invariants(test).sort(), report);
	deepStrictEqual(broken.sort(), [...test.broken].sort(), report);
	equal(result.status, broken.length ? 1 : 0, report);
	if (test.snapshot) snapshot(test, cfg, report, chart);
	const size = report.match(/TLC reached ([\d,]+) states/)[1];
	ok(
		Number(size.replaceAll(",", "")) <= 70000,
		`Split ${test.name}: ${size} states`,
	);
	console.log(
		`${test.name}: ${size} states; ${broken.length ? `expected paths: ${broken.join(", ")}` : "all rules hold"}`,
	);
}

let failed = false;
try {
	deepStrictEqual(process.argv.slice(2), update ? ["--write"] : []);
	equal(
		new Set(cases.map((test) => test.name)).size,
		cases.length,
		"Duplicate case name",
	);
	const challenged = new Set(cases.flatMap((test) => test.broken));
	for (const rule of rules)
		ok(challenged.has(rule), `No negative case: ${rule}`);
	for (const file of ["view.mjs", "TaskLease.tla"])
		copyFileSync(join(import.meta.dirname, file), join(root, file));
	for (const test of cases) {
		try {
			run(test);
		} catch (cause) {
			throw new Error(`Model check failed: ${test.name}`, { cause });
		}
	}
} catch (error) {
	console.error(error);
	failed = true;
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log(
	`${failed ? "GATE-FAILED" : "GATE-OK"} after ${((performance.now() - start) / 1000).toFixed(1)}s`,
);
if (failed) process.exitCode = 1;
