// Run the same route probes with the Web sources from the two local commits.
// No checkout, install or change to the working tree. Core dependencies stay local.
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here = import.meta.dirname;
const root = resolve(here, "../../../../..");
const folder = "packages/web/src";
for (const sha of [
	"18dc480e39a267846403d56052a737f2eda62ac5",
	"c5b21369510e3bc93c95c86e5336e53f89622062",
]) {
	const dir = mkdtempSync(join(tmpdir(), "room-route-"));
	try {
		const archive = execFileSync("git", ["archive", sha, folder], {
			cwd: root,
			maxBuffer: 16 * 1024 * 1024,
		});
		execFileSync("tar", ["-xf", "-"], { cwd: dir, input: archive });
		symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
		const cwd = join(dir, folder, "testing/room-admission-model");
		mkdirSync(cwd);
		for (const file of ["route.mjs", "crossings.mjs", "replay.mjs"])
			copyFileSync(join(here, file), join(cwd, file));
		console.log(`Web sources at ${sha}`);
		execFileSync(
			process.execPath,
			["replay.mjs", `--historical=${sha.slice(0, 8)}`],
			{ cwd, stdio: "inherit" },
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
console.log("GATE-OK (historical route evidence)");
