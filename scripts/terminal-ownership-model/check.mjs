// Same offline snapshot contract as managed-lifecycle-model. The older
// driver is a standalone command, not a library, and remains untouched.
import { equal, ok, deepStrictEqual as same } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cases, config } from "./cases.mjs";

const dir = import.meta.dirname;
const scratch = mkdtempSync(
	join(process.env.EVIDENCE ?? tmpdir(), "terminal-"),
);
const read = (path) => readFileSync(path, "utf8");
const mode = process.argv[2] ?? "--check";
const tool =
	process.env.STATECHART ??
	join(homedir(), ".agents/skills/statechart/scripts/statechart");
const jar =
	process.env.TLA2TOOLS ??
	join(dirname(realpathSync(tool)), "../../tla2tools.jar");
const java = process.env.JAVA ?? "java";
const snapshots = new Map();
function execute(program, args, name) {
	const result = spawnSync(program, args, {
		cwd: scratch,
		encoding: "utf8",
		timeout: 120000,
		env: { ...process.env, JAVA: java, TLA2TOOLS: jar, TMPDIR: scratch },
	});
	if (result.error) throw result.error;
	const text = `${result.stdout}\n${result.stderr}`;
	writeFileSync(
		join(scratch, `${name}.log`),
		`${JSON.stringify([program, ...args])}\n${text}`,
	);
	ok([0, 1].includes(result.status), text);
	return { ...result, text };
}
function run(test) {
	const name = test.name;
	const file = `${name}.cfg`;
	const spec = `${test.module}.tla`;
	const cfg = config(test, mode !== "--size");
	writeFileSync(join(scratch, file), cfg);
	if (mode === "--size") {
		const { status, text } = execute(
			java,
			[
				"-XX:+UseParallelGC",
				"-Xmx512m",
				"-cp",
				jar,
				"tlc2.TLC",
				"-workers",
				"1",
				"-config",
				file,
				spec,
			],
			name,
		);
		equal(status, 0, text);
		const size = Number(
			text.match(/(\d+) distinct states found, 0 states left/)?.[1],
		);
		ok(size > 0 && size <= 70000, text);
		console.log(`${name}: ${size} states exhausted without invariants`);
		return;
	}
	const { status, text } = execute(
		tool,
		[spec, "--config", file, "--view", "view.mjs", "--out", name],
		name,
	);
	const output = join(scratch, name);
	ok(existsSync(join(output, "report.md")), text);
	const report = read(join(output, "report.md"));
	const n = Number(
		report.match(/^TLC reached ([\d,]+) states/m)?.[1].replaceAll(",", ""),
	);
	ok(
		n > 0 &&
			n <= 70000 &&
			!/Rules not checked|TLC stopped|outside the constraints|no state that satisfies/.test(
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
	same(
		[...held, ...broken].sort(),
		[...test.rules, ...test.goals].sort(),
		report,
	);
	same(broken.sort(), [...test.broken, ...test.goals].sort(), report);
	equal(status, broken.length ? 1 : 0, report);
	const files = { [`${test.module}.cfg`]: cfg, "report.md": report };
	if (existsSync(join(output, "chart.mmd")))
		files["chart.mmd"] = read(join(output, "chart.mmd"));
	else ok(n > 500 && !broken.length && !name.startsWith("small-"), report);
	if (name.startsWith("small-"))
		ok(
			(files["chart.mmd"].match(/-->/g) ?? []).length <= 20,
			files["chart.mmd"],
		);
	if (!test.mutation) snapshots.set(name, files);
	console.log(
		`${name}: ${n} states; ${broken.length ? broken.join(", ") : "all hold"}`,
	);
}
function compare() {
	const root = join(dir, "checks");
	for (const [name, files] of snapshots) {
		const folder = join(root, name);
		if (mode === "--write") mkdirSync(folder, { recursive: true });
		for (const [file, text] of Object.entries(files)) {
			const path = join(folder, file);
			if (mode === "--write") writeFileSync(path, text);
			else equal(read(path), text, `Stale snapshot: ${path}`);
		}
		same(readdirSync(folder).sort(), Object.keys(files).sort(), folder);
	}
	same(readdirSync(root).sort(), [...snapshots.keys()].sort(), root);
}
try {
	console.log(`Scratch: ${scratch}`);
	ok(
		["--check", "--write", "--size"].includes(mode) && process.argv.length <= 3,
	);
	ok(
		existsSync(jar) && existsSync(tool),
		"Install local TLC and offline statechart first",
	);
	ok(
		/version "17[."]/.test(execute(java, ["-version"], "java").text),
		"Use Java 17",
	);
	equal(new Set(cases.map((t) => t.name)).size, cases.length);
	const negatives = cases.filter(
		(t) => t.mutation || t.name.startsWith("without-"),
	);
	for (const { rules, module } of cases)
		for (const rule of rules)
			ok(
				negatives.some((t) => t.module === module && t.broken.includes(rule)),
				`No negative control: ${rule}`,
			);
	for (const file of ["Waiting.tla", "Handoff.tla", "Decline.tla", "view.mjs"])
		copyFileSync(join(dir, file), join(scratch, file));
	for (const t of cases) {
		try {
			run(t);
		} catch (cause) {
			console.error(`Case: ${t.name}`, cause);
			process.exitCode = 1;
		}
	}
	if (!process.exitCode && mode !== "--size") compare();
} catch (error) {
	console.error(error);
	process.exitCode = 1;
} finally {
	if (!process.env.EVIDENCE) rmSync(scratch, { recursive: true, force: true });
}
console.log(
	process.exitCode ? "GATE-FAILED" : `GATE-OK (${cases.length} cases)`,
);
