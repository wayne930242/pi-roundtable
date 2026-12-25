import type { Id } from "../../types.ts";
import type { Findings } from "./findings.ts";
import type { Part } from "./part.ts";
import { sleep, type Tab, until } from "./tab.ts";

/** Beyond what a part this size can sensibly hold. */
const MOST_TABS = 60;

/** How a part looks in this size, by day or night, with its data or without any. */
export async function checkLooks(
	tab: Tab,
	part: Part,
	findings: Findings,
): Promise<void> {
	const { el } = part;
	for (const found of await part.ask("looks"))
		await findings.add(tab, { ...found, part: el });
	for (const role of new Set(await part.nameless()))
		await findings.add(tab, {
			check: "no_name",
			part: el,
			said: `a ${role} has no name: a reader of the screen says nothing of what it is`,
		});
}

/** Whether Tab comes to every control of a part, and out of it again. */
export async function checkTab(
	tab: Tab,
	part: Part,
	findings: Findings,
): Promise<void> {
	const { el } = part;
	const count = await part.ask("controls");
	const start = await tab.ask("heading", el);
	if (!count || !start) return;
	// From a press on the words above it, the next stop is the first control of the part.
	await tab.click(start);
	const reached = new Set<number>();
	let left = false;
	for (let n = 0; n < Math.min(count + 5, MOST_TABS) && !left; n++) {
		await tab.key("Tab");
		await sleep(30);
		const inside = await until(() => tab.ask("inside", el), n ? 200 : 1_000);
		if (inside) reached.add(await part.ask("active"));
		else left = true;
	}
	const missed = await part.ask("unreached", [...reached]);
	if (missed.length)
		await findings.add(tab, {
			check: "tab",
			part: el,
			said: `Tab does not come to ${missed.slice(0, 5).join(", ")}`,
		});
	if (!left && count < MOST_TABS)
		await findings.add(tab, {
			check: "tab",
			part: el,
			said: "Tab does not lead out of the part again",
		});
}

/** Presses each of the page's own controls. The one receiver has to hold what it is declared to do. */
export async function pressControls(
	tab: Tab,
	findings: Findings,
): Promise<void> {
	const controls = await tab.ask("controls");
	for (const [at, { el, name }] of controls.entries()) {
		// One that is folded away, or off for now, is pressed by nobody.
		if (!(await tab.ask("place", at))) continue;
		await sleep(50);
		const before = (await tab.ask("acts")).length;
		// Waiting for the part above can move the control. Bringing it back into view
		// can move it again. Only the last measurement is a place to press.
		const aimed = await until(async () => {
			if ((await tab.ask("stillMs")) < 600) return false;
			const point = await tab.ask("place", at);
			return (await tab.ask("stillMs")) >= 600 && { point };
		}, 5_000);
		if (!aimed) {
			await findings.add(tab, failureOf(el, name, "it never stood still"));
			continue;
		}
		if (!aimed.point) continue;
		await tab.click(aimed.point);
		let missing = "";
		await until(async () => {
			missing = await tab.ask("missing", at, before);
			return !missing;
		}, 2_000);
		if (missing) await findings.add(tab, failureOf(el, name, missing));
	}
}
const failureOf = (el: Id, name: string, missing: string) =>
	({ check: "step", part: el, said: `${name}: ${missing}` }) as const;
