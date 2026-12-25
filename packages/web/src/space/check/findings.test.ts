import { expect, test } from "bun:test";
import { Findings } from "./runner/findings.ts";
import type { Tab } from "./runner/tab.ts";
import { REPORT } from "./types.ts";

const view = { width: 390, look: "day", data: "sample" };
const tab = { view, picture: async () => "cGljdHVyZQ==" } as unknown as Tab;
const opens = (said: string) => ({ check: "opens", said }) as const;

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
