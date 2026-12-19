// Never let the probes adopt a developer database, or enter normal test discovery.
import { equal, ok, deepStrictEqual as same } from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";

const here = import.meta.dirname;
const root = resolve(here, "../..");
const scratch = mkdtempSync("/tmp/terminal-probe-");
const strict = process.argv[2] !== "--baseline";
// The reviewed probes and the unmodified runtime they measured.
const baseline = "2809e97bc3a6afb2f988cbd4dd3cc9ffd9fe6f1d";
function prepare() {
	symlinkSync(join(root, "node_modules"), join(scratch, "node_modules"), "dir");
	const files = ["package.json", "bunfig.toml", "scripts/test-preload.ts"];
	if (strict) {
		cpSync(join(root, "src"), join(scratch, "src"), { recursive: true });
		mkdirSync(join(scratch, "scripts"));
		for (const file of files)
			copyFileSync(join(root, file), join(scratch, file));
		return here;
	}
	const dir = "scripts/terminal-ownership-model";
	const archive = join(scratch, "baseline.tar");
	execFileSync(
		"git",
		[
			"archive",
			"-o",
			archive,
			baseline,
			"src",
			...files,
			`${dir}/probes.mjs`,
			`${dir}/fixtures.mjs`,
		],
		{ cwd: root },
	);
	execFileSync("tar", ["-xf", archive], { cwd: scratch });
	return join(scratch, dir);
}
try {
	if (process.argv.length > 2)
		same(process.argv.slice(2), strict ? ["--strict"] : ["--baseline"]);
	const probes = prepare();
	copyFileSync(join(probes, "fixtures.mjs"), join(scratch, "fixtures.mjs"));
	copyFileSync(join(probes, "probes.mjs"), join(scratch, "terminal.test.mjs"));
	const run = spawnSync(
		process.execPath,
		[
			"test",
			"--timeout",
			"15000",
			"./terminal.test.mjs",
			...(strict ? ["./src/core/runtime/managed-terminal.test.ts"] : []),
			"./src/core/runtime/managed-ownership.test.ts",
			"./src/core/runtime/managed-projection.test.ts",
		],
		{
			cwd: scratch,
			encoding: "utf8",
			timeout: 120000,
			env: {
				...process.env,
				TMPDIR: scratch,
				ROUNDTABLE_TEST_DATABASE_URL: "",
				TERMINAL_STRICT: strict ? "yes" : "no",
				NO_COLOR: "1",
			},
		},
	);
	process.stdout.write(run.stdout);
	process.stderr.write(run.stderr);
	if (run.error) throw run.error;
	equal(run.status, 0);
	ok(!/\b[1-9]\d* skip/.test(run.stderr));
	for (const name of [
		"default",
		"early",
		"stop",
		"withdraw",
		"expiry",
		"reset",
		"discard",
		"dispose",
		"fresh",
		"sibling",
		"batch",
		"pending",
		"decline",
		"retry",
	]) {
		for (const prefix of ["CONTROL", strict ? "CHECK" : "COUNTEREXAMPLE"])
			equal(
				run.stdout.split(`${prefix} ${name}:`).length,
				2,
				`${prefix} ${name}`,
			);
	}
	for (const name of [
		"running",
		"overlap",
		"rollback",
		"abandon",
		"cancel",
		"passive",
	])
		equal(run.stdout.split(`GUARD ${name}:`).length, 2, name);
} catch (error) {
	console.error(error);
	process.exitCode = 1;
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
console.log(process.exitCode ? "GATE-FAILED" : "GATE-OK");
