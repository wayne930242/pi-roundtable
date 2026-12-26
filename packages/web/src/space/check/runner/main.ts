import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
	CheckAnswer,
	CheckJob,
	CheckReport,
	CheckStep,
} from "../types.ts";
import { Findings } from "./findings.ts";
import { checkLooks, checkTab, pressControls } from "./looks.ts";
import { Part } from "./part.ts";
import { serve } from "./server.ts";
import { runSteps } from "./steps.ts";
import { Chromium, sleep, Tab, trace, until, type View } from "./tab.ts";

/**
 * Runs in the sealed container and nowhere else: opens the page of the check in every size and look,
 * uses it as a person would, and writes what went wrong. It is the host's own code; the part's runs
 * in its frame in the browser, as on the real page.
 */

/** How long the page may take to stand, the test of the browser's frames included. */
const OPEN_MS = 12_000;
const WIDTHS = [390, 1280] as const;
const VIEWS: View[] = WIDTHS.flatMap((width) =>
	(["day", "night"] as const).flatMap((look) =>
		(["sample", "empty"] as const).map((data) => ({ width, look, data })),
	),
);

/** A stop between two pages: there is no time for another one. */
class OutOfTime extends Error {
	constructor() {
		super("the check was not through in its time");
	}
}

async function checkAll(job: CheckJob, dir: string): Promise<CheckReport> {
	const began = Date.now();
	const at = await serve(dir, job);
	const measure = readFileSync(join(dir, "measure.js"), "utf8");
	const chromium = new Chromium();
	await chromium.start(job.args ?? []);
	const findings = new Findings(job.space.page, job.beside);
	let loads = 0;

	async function open(
		view: View,
		work: (tab: Tab) => Promise<void>,
	): Promise<void> {
		if (findings.full) return;
		if (Date.now() - began > job.budgetMs) throw new OutOfTime();
		const tab = await Tab.open(chromium, at, view);
		loads += 1;
		await findings.during(tab, undefined, async () => {
			let late = "the page";
			const stands = await until(async () => {
				if (!(await tab.stands())) return false;
				late = await tab.ask("waiting");
				return !late;
			}, OPEN_MS);
			if (!stands)
				await findings.add(tab, {
					check: "slow",
					said: `${late} did not stand after ${OPEN_MS / 1000} seconds`,
				});
			else if (await tab.ask("shut"))
				throw new Error("the browser held no frame, so no part was tried");
			else await work(tab);
			if (await tab.stands()) await findings.take(tab);
		});
		await tab.close();
	}
	const partOn = async (tab: Tab, el: string): Promise<Part | undefined> => {
		const part = await Part.of(tab, el, measure);
		// Its end, or that no frame holds, is among what the page noted.
		if (!part && !(await tab.ask("faults")).some(({ part }) => part === el))
			await findings.add(tab, {
				check: "opens",
				part: el,
				said: "the part is not on the page as it opens",
			});
		return part;
	};

	try {
		for (const view of VIEWS) {
			await open(view, async (tab) => {
				// What a part does right after it opened counts as well.
				await sleep(300);
				const over = await tab.ask("overflows");
				if (over)
					await findings.add(tab, {
						check: "overflow",
						said: `the page is ${over} pixels wider than its place`,
					});
				for (const { el } of job.parts)
					await findings.during(tab, el, async () => {
						const part = await partOn(tab, el);
						if (!part) return;
						await checkLooks(tab, part, findings);
						if (view.look === "day" && view.data === "sample")
							await checkTab(tab, part, findings);
					});
			});
			// A part that does not open fails everything else as well.
			if (findings.all.some(({ check }) => check === "opens")) break;
		}
		if (!findings.all.some(({ check }) => check === "opens"))
			for (const width of WIDTHS) {
				const view = { width, look: "day", data: "sample" } as const;
				for (const { el, steps } of job.parts)
					await open(view, (tab) => tryPart(tab, el, steps));
				await open(view, (tab) => pressControls(tab, findings));
			}
	} catch (error) {
		// Not everything was tried, so without a failure this is no answer.
		if (!(error instanceof OutOfTime) || !findings.all.length) throw error;
	}
	async function tryPart(tab: Tab, el: string, steps: CheckStep[]) {
		await findings.during(tab, el, async () => {
			const part = await partOn(tab, el);
			if (part) await runSteps(tab, part, steps, findings);
		});
	}
	await chromium.close();
	return {
		failures: findings.all,
		...(findings.picture && { picture: findings.picture }),
		loads,
		ms: Date.now() - began,
	};
}

async function answer(): Promise<CheckAnswer> {
	const dir = dirname(process.argv[1] ?? "");
	try {
		const job: CheckJob = JSON.parse(
			readFileSync(join(dir, "job.json"), "utf8"),
		);
		return await checkAll(job, dir);
	} catch (error) {
		return { broken: error instanceof Error ? error.message : `${error}` };
	}
}
process.stdout.write(JSON.stringify({ ...(await answer()), trace }), () =>
	process.exit(0),
);
