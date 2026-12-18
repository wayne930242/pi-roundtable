import { expect, test } from "bun:test";
import { ZH_TW } from "../src/i18n/zh-tw.ts";

test("a paused schedule has a state distinct from its pause action", () => {
	expect(ZH_TW.Pause).toBe("暫停");
	expect(ZH_TW.Paused).toBe("已暫停");
});
