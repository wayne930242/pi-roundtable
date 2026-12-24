import { inwardControls, isolationCases, outwardControls } from "./cases.ts";
import { type Arrival, localOutside, pageAssets } from "./job.ts";
import { buildWorld } from "./world.mjs";

/**
 * The same probe for a browser opened by hand, such as Safari: `bun src/space/frame/probe/serve.ts`
 * in `packages/web`, then the addresses it prints. It tells here who reached the listener. Lookups
 * of names that end in `lookup.example` show only in the machine's own traffic, for example with
 * `sudo tcpdump -i any -n port 53`.
 */
const PAGE_PORT = 8000;
const cases = await isolationCases(localOutside);
const controls = [
	...(await outwardControls(localOutside)),
	...(await inwardControls(localOutside)),
];
const world = await buildWorld({
	cases: [...cases, ...controls],
	assets: await pageAssets(),
	pagePort: PAGE_PORT,
	outsidePort: 9000,
});
const addresses = (all: readonly { name: string }[]) =>
	all.map(({ name }) => `  http://127.0.0.1:${PAGE_PORT}/${name}/`).join("\n");
const tell = (text: string) => process.stdout.write(`${text}\n`);
tell(`The product. Nothing may arrive, and no line may be red:
${addresses(cases)}
One guard gone in each. Here something arrives, or a line is red:
${addresses(controls)}
`);
let told = 0;
setInterval(() => {
	const fresh: Arrival[] = world.arrived.slice(told);
	told += fresh.length;
	for (const { names, first } of fresh)
		tell(`arrived: ${names.join(", ") || "without a name"}  ${first}`);
}, 1_000);
