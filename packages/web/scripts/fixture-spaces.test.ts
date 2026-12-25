import { expect, test } from "bun:test";
import { checkDef } from "../src/space/definition.ts";
import { healthHost } from "../src/space/example/health.ts";
import { healthOf } from "./fixture-spaces.ts";

test("the health Space of the fixture names the knight and the schedule it is given, and no other", () => {
	const def = healthOf({ agent: "nurse", schedule: "1" });
	const there = { ...healthHost, agents: ["nurse"], schedules: ["1"] };
	expect(checkDef(def, undefined, there)).toMatchObject({ ok: true });
	expect(JSON.stringify(def)).not.toContain("daily-recovery");
});
