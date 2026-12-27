import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { abandonedTempDirs, PID } from "./test-temp-dirs.ts";

const root = resolve(import.meta.dir, "..");

test("a run leaves nothing in the temporary directory, though a test fails and none cleans up", () => {
	const outer = mkdtempSync(join(tmpdir(), "outer-"));
	const suite = mkdtempSync(join(tmpdir(), "suite-"));
	const saw = join(suite, "saw");
	writeFileSync(
		join(suite, "bunfig.toml"),
		`[test]\npreload = [${JSON.stringify(resolve(root, "scripts/test-temp-preload.ts"))}]\n`,
	);
	for (const [name, end] of [
		["a", "throw new Error('fails');"],
		["b", ""],
	])
		writeFileSync(
			join(suite, `${name}.test.ts`),
			`import { test } from "bun:test";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("leaves a folder", () => {
	const dir = mkdtempSync(join(tmpdir(), "left-"));
	writeFileSync(join(dir, "file"), "x");
	appendFileSync(${JSON.stringify(saw)}, dir + "\\n");
	${end}
});
`,
		);
	const run = Bun.spawnSync([process.execPath, "test"], {
		cwd: suite,
		env: { ...process.env, TMPDIR: outer },
		stdout: "pipe",
		stderr: "pipe",
	});
	expect(run.exitCode).toBe(1);
	const dirs = readFileSync(saw, "utf8").trim().split("\n");
	expect(dirs).toHaveLength(2);
	for (const dir of dirs) expect(dir.startsWith(outer)).toBe(true);
	expect(readdirSync(outer)).toEqual([]);
});

test("the sweep takes the directory of a run that is gone, and no other", () => {
	const dir = mkdtempSync(join(tmpdir(), "sweep-"));
	const gone = Bun.spawnSync(["true"]).pid;
	for (const [name, pid] of [
		["rtgone12", gone],
		["rtlive12", process.pid],
	] as const) {
		mkdirSync(join(dir, name));
		writeFileSync(join(dir, name, PID), String(pid));
	}
	mkdirSync(join(dir, "rtother1"));
	expect(abandonedTempDirs(dir)).toEqual([join(dir, "rtgone12")]);
});

test("every package's tests run in such a directory", () => {
	for (const name of readdirSync(join(root, "packages"))) {
		const dir = join(root, "packages", name);
		if (!existsSync(join(dir, "package.json"))) continue;
		expect(readFileSync(join(dir, "bunfig.toml"), "utf8"), name).toMatch(
			/scripts\/test-(temp-)?preload\.ts/,
		);
	}
});
