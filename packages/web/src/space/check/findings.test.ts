import { expect, test } from "bun:test";
import { Findings } from "./runner/findings.ts";
import { pressControls } from "./runner/looks.ts";
import type { Tab } from "./runner/tab.ts";
import { REPORT } from "./types.ts";

const view = { width: 390, look: "day", data: "sample" };
const tab = { view, picture: async () => "cGljdHVyZQ==" } as unknown as Tab;
const opens = (said: string) => ({ check: "opens", said }) as const;

test("a form moves during the wait and again when brought into view", async () => {
	let y = 420;
	let clicked: number[] = [];
	let settled = false;
	const moving = {
		...tab,
		async ask(what: string) {
			if (what === "controls") return [{ el: "entry", name: "Save" }];
			if (what === "acts") return [];
			if (what === "place") {
				if (y === 720) settled = false;
				return [100, y];
			}
			if (what === "stillMs") {
				if (settled) return 650;
				settled = true;
				y = y === 420 ? 720 : 500;
				return 0;
			}
			if (what === "missing") return "";
			throw new Error(what);
		},
		async click(point: number[]) {
			clicked = point;
		},
	} as unknown as Tab;
	await pressControls(moving, new Findings("today"));
	expect(clicked).toEqual([100, 500]);
});

test("a live part beside the tried one neither ends the check nor fills the report", async () => {
	const findings = new Findings("pots", ["old"]);
	for (let n = 0; n <= REPORT.failures; n++)
		await findings.add(tab, { ...opens(`failed ${n}`), part: "old" });
	expect(findings.full).toBe(false);
	expect(findings.all).toEqual([]);
	expect(findings.picture).toBeUndefined();
	await findings.add(tab, { ...opens("not there"), part: "plan" });
	await findings.add(tab, opens("nothing at all"));
	expect(findings.all.map(({ part }) => part)).toEqual(["plan", undefined]);
	expect(findings.picture).toBe("cGljdHVyZQ==");
});
