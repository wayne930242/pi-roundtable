import { expect, test } from "bun:test";
import { room, run } from "./route.mjs";

const gate = ["gate:1", "refused:gated", "gate:0"];

async function refuseLeave(a) {
	a.gate(true);
	await a.send("unsubscribe");
	expect(a.member()).toBe(true);
	expect(a.c.gated).toBe(true);
}

async function lift(a) {
	a.gate(false);
	await a.send("visibility");
	expect(a.c.gated).toBe(false);
}

for (const before of [true, false]) {
	test(`a check started ${before ? "before leave" : "after refusal"} holds the replay and the next post`, async () => {
		await run(async ({ a, ask, refresh, post }) => {
			ask();
			await a.send("subscribe");
			expect(a.frames.splice(0)).toEqual(["prompt:open", "activity"]);
			const pending = before ? await refresh() : undefined;
			await refuseLeave(a);
			const answer = pending ?? (await refresh());
			await lift(a);
			await post();
			expect(a.frames).toEqual(gate);
			await answer();
			expect(a.member()).toBe(true);
			expect(a.ready()).toBe(true);
			expect(a.frames.slice(3).sort()).toEqual(["post:new", "prompt:open"]);
		});
	});
}

for (const latest of ["original", "replacement"]) {
	for (const allow of [true, false]) {
		test(`two refused leaves keep only the latest replay and posts: ${latest} check grants ${allow}`, async () => {
			await run(async ({ a, ask, render, refresh, post, notices }) => {
				await a.send("subscribe");
				expect(a.frames.splice(0)).toEqual(["activity"]);
				const finish = await render();
				const first = await refresh();
				await post("old");
				await refuseLeave(a);
				const withdraw = ask("obsolete");
				await lift(a);
				await post("before-second-leave");
				withdraw();
				await refuseLeave(a);
				const close = ask();
				await post("gated");
				await lift(a);
				await post("one");
				const answer = latest === "original" ? first : await refresh();
				close();
				await post("two");
				if (answer !== first) await first(!allow);
				expect(a.ready()).toBe(false);
				expect(a.member()).toBe(true);
				expect(a.frames.splice(0)).toEqual([...gate, ...gate]);
				await answer(allow);
				expect(a.member()).toBe(allow);
				expect(notices).toEqual(allow ? [] : [["a", room, false]]);
				const sent = [...a.frames];
				await finish();
				expect(a.frames).toEqual(sent);
				if (!allow) expect(sent).toEqual(["direct"]);
				else {
					const host = (frame) => frame.startsWith("post:");
					expect(sent.filter(host)).toEqual(["post:one", "post:two"]);
					expect(sent.filter((frame) => !host(frame))).toEqual([
						"prompt:open",
						"closed:open",
					]);
				}
			});
		});
	}
}
