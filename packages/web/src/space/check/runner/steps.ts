import type { CheckAct, CheckStep } from "../types.ts";
import type { Findings } from "./findings.ts";
import { type Part, plain } from "./part.ts";
import { sleep, type Tab, until } from "./tab.ts";

/** How long what a step waits for may take. */
const WAIT_MS = 3_000;

const sorted = (value: object): string =>
	JSON.stringify(
		Object.entries(value).sort(([one], [other]) => (one < other ? -1 : 1)),
	);
const told = (acts: readonly CheckAct[]): string =>
	acts.length ? JSON.stringify(acts) : "nothing";

/** Does the test of a part step by step, and stops at the first that fails: the others rest on it. */
export async function runSteps(
	tab: Tab,
	part: Part,
	steps: readonly CheckStep[],
	findings: Findings,
): Promise<void> {
	/** The acts that a step has named already. */
	let seen = (await tab.ask("acts")).length;
	for (const [at, step] of steps.entries()) {
		const wrong = await runStep(step);
		if (!wrong) continue;
		await findings.add(tab, {
			check: "step",
			part: part.el,
			said: `step ${at + 1} of its test, ${JSON.stringify(step)}: ${wrong}`,
		});
		return;
	}
	// The scripted test cannot omit a control simply by never naming it.
	for (const control of await part.untouched()) {
		const wrong = await part.pressNode(control);
		if (wrong) {
			await findings.add(tab, { check: "step", part: part.el, said: wrong });
			return;
		}
		await sleep(100);
		await findings.take(tab);
	}
	await sleep(300);
	const more = (await tab.ask("acts")).slice(seen);
	if (more.length)
		await findings.add(tab, {
			check: "step",
			part: part.el,
			said: `it recorded what no step of its test names: ${told(more)}`,
		});

	async function runStep(step: CheckStep): Promise<string> {
		if ("press" in step) return part.press(step.press);
		if ("type" in step) {
			const wrong = await part.press(step.into);
			if (!wrong) await tab.type(step.type);
			return wrong;
		}
		if ("key" in step) {
			await tab.key(step.key);
			return "";
		}
		if ("recorded" in step) return recorded(step.recorded);
		const [text, wanted] =
			"see" in step ? [step.see, true] : [step.gone, false];
		const found = await until(
			async () => (await part.words()).includes(plain(text)) === wanted,
			WAIT_MS,
		);
		if (found) return "";
		return wanted
			? `it is not there; the part reads: ${plain(await part.ask("text")).slice(0, 160)}`
			: "it is still there";
	}

	/** Exactly this came of the steps since the last one that named a record. */
	async function recorded({
		do: action,
		kind,
		vals,
	}: Extract<CheckStep, { recorded: unknown }>["recorded"]): Promise<string> {
		let came: CheckAct[] = [];
		await until(async () => {
			// The page asks before it changes a record, and here nobody but the check can answer.
			const yes = await tab.ask("yes");
			if (yes) await tab.click(yes);
			came = (await tab.ask("acts")).slice(seen);
			return came.length > 0;
		}, WAIT_MS);
		// A second one would come right behind it.
		await sleep(200);
		came = (await tab.ask("acts")).slice(seen);
		seen += came.length;
		const [act, more] = came;
		if (
			act &&
			!more &&
			act.do === action &&
			act.kind === kind &&
			sorted(act.vals) === sorted(vals)
		)
			return "";
		const refused = await tab.ask("refused");
		return `what came was ${told(came)}${refused.length ? `, and this was refused: ${refused.at(-1)}` : ""}`;
	}
}
