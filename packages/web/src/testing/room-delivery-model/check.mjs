// Like scripts/task-lease-model/check.mjs, keep raw TLC files in scratch and
// compare the entire verdict, including the rules that still hold in a red run.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { cases, config, invariants, rules } from "./cases.mjs";

const tool =
	process.env.STATECHART ??
	join(homedir(), ".agents/skills/statechart/scripts/statechart");
const dir = import.meta.dirname;
const scratch = mkdtempSync(join(tmpdir(), "room-delivery-"));
const read = (path) => readFileSync(path, "utf8");
const write = process.argv[2] === "--write";
const sizeOnly = process.argv[2] === "--size";
const snapshots = new Map();

function execute(program, args) {
	const result = spawnSync(program, args, {
		cwd: scratch,
		encoding: "utf8",
		timeout: 90000,
		env: { ...process.env, TMPDIR: scratch },
	});
	if (result.error) throw result.error;
	ok(
		result.status === 0 || result.status === 1,
		`${result.status}: ${result.stderr}\n${result.stdout}`,
	);
	return result;
}

function run(test) {
	const file = `${test.name}.cfg`;
	const cfg = config(test, !sizeOnly);
	writeFileSync(join(scratch, file), cfg);
	if (sizeOnly) {
		ok(
			process.env.TLA2TOOLS,
			"--size requires TLA2TOOLS pointing to the installed jar",
		);
		const result = execute(process.env.JAVA ?? "java", [
			"-XX:+UseParallelGC",
			"-Xmx512m",
			"-cp",
			process.env.TLA2TOOLS,
			"tlc2.TLC",
			"-workers",
			"1",
			"-config",
			file,
			"RoomDelivery.tla",
		]);
		equal(result.status, 0, result.stdout);
		const size = Number(
			result.stdout.match(/(\d+) distinct states found, 0 states left/)?.[1],
		);
		ok(size > 0 && size <= 70000, result.stdout);
		console.log(`${test.name}: ${size} states without invariants`);
		return;
	}
	const result = execute(tool, [
		"RoomDelivery.tla",
		"--config",
		file,
		"--view",
		"view.mjs",
		"--out",
		test.name,
	]);
	const output = join(scratch, test.name);
	const report = read(join(output, "report.md"));
	const size = Number(
		report.match(/^TLC reached ([\d,]+) states/m)?.[1].replaceAll(",", ""),
	);
	ok(size > 0 && size <= 70000, report);
	ok(
		!/Rules not checked|TLC stopped|no state that satisfies|outside the constraints/.test(
			report,
		),
		report,
	);
	const held =
		report.match(/^## Rules that hold\n(.+)$/m)?.[1].split(", ") ?? [];
	const broken = Array.from(
		report.matchAll(/^## (\w+) breaks\nThe shortest path has \d+ steps?:/gm),
		(m) => m[1],
	);
	deepStrictEqual([...held, ...broken].sort(), invariants(test).sort(), report);
	deepStrictEqual(broken.sort(), [...test.broken].sort(), report);
	equal(result.status, broken.length ? 1 : 0, report);
	const files = { "RoomDelivery.cfg": cfg, "report.md": report };
	const chart = join(output, "chart.mmd");
	if (existsSync(chart)) files["chart.mmd"] = read(chart);
	else ok(size > 500 && !broken.length && test.name !== "small", report);
	if (test.snapshot) snapshots.set(test.name, files);
	console.log(
		`${test.name}: ${size} states; ${broken.length ? `expected paths: ${broken.join(", ")}` : "all rules hold"}`,
	);
}

function compare(root, expected) {
	deepStrictEqual(
		readdirSync(root).sort(),
		[...expected].sort(),
		`Unexpected files in ${root}`,
	);
}
function snapshot() {
	const root = join(dir, "checks");
	for (const [name, files] of snapshots) {
		const folder = join(root, name);
		if (write) mkdirSync(folder, { recursive: true });
		for (const [file, text] of Object.entries(files)) {
			const path = join(folder, file);
			if (write) writeFileSync(path, text);
			else equal(read(path), text, `Stale snapshot: ${path}`);
		}
		compare(folder, Object.keys(files));
	}
	compare(root, snapshots.keys());
}

try {
	deepStrictEqual(
		process.argv.slice(2),
		write ? ["--write"] : sizeOnly ? ["--size"] : [],
	);
	equal(new Set(cases.map((test) => test.name)).size, cases.length);
	const challenged = cases
		.filter(
			(test) =>
				(!test.snapshot && !test.witnesses) || test.name.startsWith("without-"),
		)
		.flatMap((test) => test.broken);
	for (const rule of rules)
		ok(challenged.includes(rule), `No negative control: ${rule}`);
	for (const file of ["RoomDelivery.tla", "view.mjs"])
		copyFileSync(join(dir, file), join(scratch, file));
	for (const test of cases) {
		try {
			run(test);
		} catch (cause) {
			throw new Error(`Case: ${test.name}`, { cause });
		}
	}
	if (!sizeOnly) snapshot();
} catch (error) {
	console.error(error);
	process.exitCode = 1;
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
console.log(
	process.exitCode ? "GATE-FAILED" : `GATE-OK (${cases.length} cases)`,
);
