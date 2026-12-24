import { FrameTrials } from "../trial-server.ts";
import {
	bridgeCases,
	inwardControls,
	isolationCases,
	outwardControls,
} from "./cases.ts";
import { hostileCases, trialCases } from "./hostile.ts";
import { localOutside, pageAssets } from "./job.ts";
import { buildWorld } from "./world.mjs";

/**
 * The same probe for a browser opened by hand, such as Safari: in `packages/web`,
 * `bun src/space/frame/probe/serve.ts`, then the addresses it prints. A lookup of a name that ends
 * in `lookup.example` shows only in the machine's own traffic, for example with
 * `sudo tcpdump -i any -n port 53`.
 */
const PAGE_PORT = 8000;
/** A name of its own: cookies of `127.0.0.1` are shared with every other server on this machine. */
const PAGE = `http://space-frame.localhost:${PAGE_PORT}`;
const cases = await isolationCases(localOutside);
const controls = [
	...(await outwardControls(localOutside)),
	...(await inwardControls(localOutside)),
];
const bridge = [...bridgeCases(), ...hostileCases()];
const trials = trialCases();
await buildWorld({
	cases: [
		// The parts run in every browser here, so that one sees what they would do in it.
		...[...cases, ...controls, ...bridge].map((one) => ({
			...one,
			trial: "told" as const,
		})),
		...trials,
	],
	trials: new FrameTrials(),
	assets: await pageAssets(),
	pagePort: PAGE_PORT,
	outsidePort: 9000,
});
const addresses = (all: readonly { name: string }[]) =>
	all.map(({ name }) => `  ${PAGE}/${name}/`).join("\n");
console.log(`Whether this browser holds a frame at all, as the product asks it. In all the pages after these
it is told that it does:
${addresses(trials)}
The product. Nothing may arrive, and no line may be red:
${addresses(cases)}
One guard gone in each. Here something arrives, or a line is red. "no-sandbox" opens dialogs and
asks for permissions: refuse them, and use a browser profile that holds nothing of yours:
${addresses(controls)}
The bridge. "hangs" ends as "stuck", and freezes the page if the frame shares its process:
${addresses(bridge)}
Who reached the listener so far: ${PAGE}/arrived`);
