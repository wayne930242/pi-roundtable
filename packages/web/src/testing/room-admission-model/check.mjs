// One temporary directory per case: TLC never writes into the checkout.
import { equal, ok, deepStrictEqual as same } from "node:assert/strict";
import { execFile } from "node:child_process";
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
import { parseArgs, promisify } from "node:util";
import { cases, config, invariants } from "./cases.mjs";

const {
	values: { write, size, only },
} = parseArgs({
	options: {
		write: { type: "boolean" },
		size: { type: "boolean" },
		only: { type: "string" },
	},
});
ok(!(write && (size || only)), "Regenerate only from a full rule check");
const selected = only ? cases.filter((t) => t.name === only) : cases;
ok(selected.length);
equal(new Set(cases.map((t) => t.name)).size, cases.length);
for (const rule of invariants)
	ok(
		cases.some(
			(t) =>
				(t.settings.fault || t.settings.without) && t.broken.includes(rule),
		),
		`No mutation for ${rule}`,
	);
const root = import.meta.dirname;
const tool =
	process.env.STATECHART ??
	join(homedir(), ".agents/skills/statechart/scripts/statechart");
const read = (path) => readFileSync(path, "utf8");
const snapshots = new Map();

async function execute(cwd, cmd, args, status) {
	const options = {
		cwd,
		env: { ...process.env, TMPDIR: cwd },
		timeout: 90000,
		maxBuffer: 4 * 1024 * 1024,
	};
	try {
		const { stdout } = await promisify(execFile)(cmd, args, options);
		return { code: 0, stdout };
	} catch (err) {
		if (err.code === 1 && status === 1)
			return { code: err.code, stdout: err.stdout };
		throw new Error(`${err.message}\n${err.stdout}\n${err.stderr}`, {
			cause: err,
		});
	}
}
async function check(t) {
	const cwd = mkdtempSync(join(tmpdir(), "room-admission-"));
	try {
		for (const f of ["RoomAdmission.tla", "view.mjs"])
			copyFileSync(join(root, f), join(cwd, f));
		const file = "RoomAdmission.cfg";
		const text = config(t, !size);
		writeFileSync(join(cwd, file), text);
		if (size) {
			ok(process.env.TLA2TOOLS, "Set TLA2TOOLS to the local jar for plain TLC");
			const { stdout } = await execute(
				cwd,
				process.env.JAVA ?? "java",
				[
					"-XX:+UseParallelGC",
					"-Xmx512m",
					"-cp",
					process.env.TLA2TOOLS,
					"tlc2.TLC",
					"-workers",
					"1",
					"-config",
					file,
					"RoomAdmission.tla",
				],
				0,
			);
			const count = Number(
				stdout.match(/(\d+) distinct states found, 0 states left/)?.[1],
			);
			ok(count > 1 && count <= 70000, stdout);
			return `${count} states without invariants`;
		}
		const status = t.broken.length ? 1 : 0;
		const { code } = await execute(
			cwd,
			tool,
			[
				"RoomAdmission.tla",
				"--config",
				file,
				"--view",
				"view.mjs",
				"--out",
				"out",
			],
			status,
		);
		const out = join(cwd, "out");
		const report = read(join(out, "report.md"));
		const count = Number(
			report.match(/^TLC reached ([\d,]+) states/m)?.[1].replaceAll(",", ""),
		);
		ok(
			count > 1 &&
				count <= 70000 &&
				!/Rules not checked|TLC stopped|outside the constraints/.test(report),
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
			[...invariants, ...t.witnesses].sort(),
			report,
		);
		same(broken.sort(), [...t.broken].sort(), report);
		equal(code, status, report);
		const files = { [file]: text, "report.md": report };
		if (existsSync(join(out, "chart.mmd")))
			files["chart.mmd"] = read(join(out, "chart.mmd"));
		else ok(count > 500 && !broken.length && t.name !== "small", report);
		if (t.snapshot) snapshots.set(t.name, files);
		if (only) console.log(report);
		return `${count} states; ${broken.length ? `expected: ${broken.join(", ")}` : "all hold"}`;
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
}
function verify() {
	const checks = join(root, "checks");
	for (const [name, files] of snapshots) {
		const dir = join(checks, name);
		if (write) mkdirSync(dir, { recursive: true });
		for (const [file, content] of Object.entries(files)) {
			const path = join(dir, file);
			if (write) writeFileSync(path, content);
			else equal(read(path), content, `Stale snapshot: ${path}`);
		}
		same(readdirSync(dir).sort(), Object.keys(files).sort(), dir);
	}
	if (!only)
		same(readdirSync(checks).sort(), [...snapshots.keys()].sort(), checks);
}
try {
	const queue = selected.values();
	const errors = [];
	async function worker() {
		for (const t of queue) {
			try {
				console.log(`${t.name}: ${await check(t)}`);
			} catch (err) {
				errors.push(t.name);
				console.error(t.name, err);
			}
		}
	}
	await Promise.all([worker(), worker()]);
	same(errors, [], "Failed model cases");
	if (!size) verify();
	console.log(
		`GATE-OK (${selected.length} cases, ${snapshots.size} snapshots)`,
	);
} catch (error) {
	console.error(error);
	console.log("GATE-FAILED");
	process.exitCode = 1;
}
