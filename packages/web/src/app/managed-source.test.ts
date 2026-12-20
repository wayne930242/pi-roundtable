import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { managedWeb, need, single, toolName } from "../testing/managed-web.ts";

describeDb("Web origin on the registered managed runtime", () => {
	test("the native prompt spends a bound operation once without another turn", async () => {
		const h = await managedWeb();
		try {
			expect(h.surface.surface).toBe("app");
			expect(h.api.coverage()).toContain(toolName);
			await h.issue();
			expect(h.state.turns).toBe(1);
			const shown = need(h.client.frames.find((f) => f.type === "prompt"));
			expect(shown.room).toBe(single);
			const counts = [h.state.models, h.state.turns];
			await h.client.press(shown.prompt.id);
			await h.context.queue.run(single, async () => {});
			expect(h.effects).toHaveLength(1);
			expect(h.effects[0]?.approvedPrompt).toBe(shown.prompt.id);
			expect([h.state.models, h.state.turns]).toEqual(counts);
			expect(
				h.client.frames.filter((f) => f.type === "prompt_closed"),
			).toMatchObject([{ prompt: shown.prompt.id, outcome: "approved" }]);
		} finally {
			await h.close();
		}
	}, 30000);
});
