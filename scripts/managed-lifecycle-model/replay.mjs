// Run Bun's actual Pi and PostgreSQL fixtures in a disposable copy. The probes
// have no test filename in the checkout and must never adopt a developer DB.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const here = import.meta.dirname;
const root = resolve(here, "../..");
// PostgreSQL's socket path must also fit in sockaddr_un on macOS.
const scratch = mkdtempSync("/tmp/approval-probe-");
const strict = process.argv[2] !== "--baseline";
const baseline = "9632959d2a988559d080c655db122e1e949fd549";

// Only the historical fixture needs instrumentation in the disposable copy.
function instrument(path, replacements) {
	const file = join(scratch, "src/core/testing", path);
	let source = readFileSync(file, "utf8");
	for (const [before, after] of replacements) {
		equal(source.split(before).length, 2, `${path}: ${before}`);
		source = source.replace(before, after);
	}
	writeFileSync(file, source);
}

function prepare() {
	symlinkSync(join(root, "node_modules"), join(scratch, "node_modules"), "dir");
	const files = ["package.json", "bunfig.toml", "scripts/test-preload.ts"];
	if (strict) {
		cpSync(join(root, "src"), join(scratch, "src"), { recursive: true });
		mkdirSync(join(scratch, "scripts"));
		for (const file of files)
			copyFileSync(join(root, file), join(scratch, file));
		copyFileSync(join(here, "probes.mjs"), join(scratch, "probes.test.mjs"));
		return;
	}
	const probes = "scripts/managed-lifecycle-model/probes.mjs";
	const archive = join(scratch, "baseline.tar");
	execFileSync(
		"git",
		["archive", "-o", archive, baseline, "src", probes, ...files],
		{ cwd: root },
	);
	execFileSync("tar", ["-xf", archive], { cwd: scratch });
	copyFileSync(join(scratch, probes), join(scratch, "probes.test.mjs"));
	instrument("fixture-database.ts", [
		["fixture?: string,", "fixture?: string, max = 4,"],
		["new SQL(url.href, { max: 4 })", "new SQL(url.href, { max })"],
	]);
	instrument("managed-fixture.ts", [
		["function managedFixture()", "function managedFixture(max = 4)"],
		["await scratchDatabase()", "await scratchDatabase(undefined, max)"],
		[
			"confirmations,\n\t\t\t\tlogger:",
			"confirmations, conversationOf: (key) => state.conversation?.(key),\n\t\t\t\tlogger:",
		],
		["sql: db.sql,", "sql: db.sql, url: db.url, peer: start,"],
	]);
}

try {
	if (process.argv.length > 2)
		deepStrictEqual(
			process.argv.slice(2),
			strict ? ["--strict"] : ["--baseline"],
		);
	prepare();
	const run = spawnSync(
		process.execPath,
		[
			"test",
			"--timeout",
			"15000",
			"./probes.test.mjs",
			...(strict
				? [
						"./src/core/runtime/managed-ownership.test.ts",
						"./src/core/runtime/managed-projection.test.ts",
					]
				: []),
			...["managed-approvals", "managed-races", "approval-operation-store"].map(
				(name) => `./src/core/runtime/${name}.test.ts`,
			),
		],
		{
			cwd: scratch,
			encoding: "utf8",
			timeout: 120000,
			env: {
				...process.env,
				TMPDIR: scratch,
				ROUNDTABLE_TEST_DATABASE_URL: "",
				PROBE_STRICT: strict ? "yes" : "no",
			},
		},
	);
	process.stdout.write(run.stdout);
	process.stderr.write(run.stderr);
	if (run.error) throw run.error;
	equal(run.status, 0);
	ok(!/\b[1-9]\d* skip/.test(run.stderr));
	for (const label of [
		"direct",
		"sibling",
		"readers",
		"queued",
		"fence",
		"running",
	]) {
		for (const outcome of ["CONTROL", strict ? "CHECK" : "COUNTEREXAMPLE"]) {
			equal(
				run.stdout.split(`${outcome} ${label}:`).length,
				2,
				`${outcome} ${label}`,
			);
		}
	}
} catch (error) {
	console.error(error);
	process.exitCode = 1;
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
console.log(process.exitCode ? "GATE-FAILED" : "GATE-OK");
