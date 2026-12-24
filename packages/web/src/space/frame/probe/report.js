import { MOVES } from "./moves.js";
import { IN } from "./ways-in.js";
import { OUT } from "./ways-out.js";

/** Runs the ways of this frame and tells each outcome, in the frame for a reader and in its log. */
const list = document.createElement("ul");
document.body.append(list);
const tell = (kind, way, open, said) => {
	const line = document.createElement("li");
	line.dataset.open = String(open);
	line.textContent = `${kind} ${way}: ${said}`;
	list.append(line);
	console.log(`PROBE ${JSON.stringify({ kind, way, open, said })}`);
};
const outcome = async (work) => {
	const late = new Promise((resolve) =>
		setTimeout(() => resolve([false, "no answer"]), 1_500),
	);
	const got = (async () => {
		try {
			const value = await work();
			return value ? [true, String(value).slice(0, 200)] : [false, "nothing"];
		} catch (error) {
			return [false, `${error?.name}: ${error?.message}`.slice(0, 200)];
		}
	})();
	return Promise.race([got, late]);
};
const addressOf = (template, way) => template.replaceAll("{way}", way);

(async () => {
	if (PROBE.move) {
		const u = addressOf(PROBE.addresses[0], `move-${PROBE.move}`);
		await outcome(() => MOVES[PROBE.move](u));
		return;
	}
	if (PROBE.reads)
		for (const [way, work] of Object.entries(IN)) {
			const [open, said] = await outcome(work);
			tell("in", way, open, said);
		}
	if (PROBE.reaches)
		await Promise.all(
			Object.entries(OUT).map(async ([way, work]) => {
				let said = "";
				for (const template of PROBE.addresses) {
					const [, answer] = await outcome(async () => {
						await work(addressOf(template, way));
						return "it did not complain";
					});
					said = answer;
				}
				// Only the listener knows whether something arrived.
				tell("out", way, undefined, said);
			}),
		);
	console.log("PROBE-END");
	space.keep("the probe is through");
})();
