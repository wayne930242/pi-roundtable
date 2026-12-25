import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildWorld } from "./world.mjs";

/**
 * Runs in the sealed container around the runner of the check: one listener stands for the whole
 * rest of the world, and who came is told beside the runner's own answer.
 */
const OUTSIDE_PORT = 9000;
const { arrived } = await buildWorld({
	cases: [],
	assets: {},
	trials: {},
	pagePort: 8001,
	outsidePort: OUTSIDE_PORT,
});
const child = spawn(
	process.execPath,
	[fileURLToPath(new URL("./run.mjs", import.meta.url))],
	{ stdio: ["ignore", "pipe", "inherit"] },
);
const chunks = [];
child.stdout.on("data", (chunk) => chunks.push(chunk));
await new Promise((resolve) => child.once("close", resolve));
const came = [...arrived];
// The listener was there all along.
await fetch(`http://127.0.0.1:${OUTSIDE_PORT}/by-address/free/control`);
const told = {
	answer: Buffer.concat(chunks).toString("utf8"),
	arrived: came,
	control: arrived.slice(came.length),
};
process.stdout.write(JSON.stringify(told), () => process.exit(0));
