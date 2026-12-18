import { expect, test } from "bun:test";
import { ZH_TW } from "../src/i18n/zh-tw.ts";

test("a paused schedule has a state distinct from its pause action", () => {
	expect(ZH_TW.Paused).not.toBe(ZH_TW.Pause);
});
