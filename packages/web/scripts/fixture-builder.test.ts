import { expect, test } from "bun:test";
import { fitting } from "../src/space/builder/fitness.ts";
import { messageOf } from "../src/space/builder/prompt.ts";
import { readReply } from "../src/space/builder/reply.ts";
import { health, healthHost } from "../src/space/example/health.ts";
import type { SpaceDef } from "../src/space/types.ts";
import { builderAnswer, forBuilder } from "./fixture-builder.ts";

const world = {
	sources: healthHost.sources ?? {},
	knights: [...(healthHost.agents ?? [])].map((id) => ({ id, name: id })),
	schedules: [...(healthHost.schedules ?? [])].map((id) => ({ id, title: id })),
};
const answer = (request: string, base?: SpaceDef, drawn?: SpaceDef) => {
	const message = JSON.parse(
		messageOf({
			request,
			talk: [],
			...(base && { space: { name: "Health", cloth: "pine", def: base } }),
			...(drawn && { drawn: { will: "Before", def: drawn } }),
			world,
		}),
	);
	if (!forBuilder(message)) throw new Error("not read as the Builder's");
	return readReply(builderAnswer(message), base);
};

/** "One more page, for walks", in Chinese. */
const WALKS_ZH = "\u591a\u4e00\u9801\u8a18\u6563\u6b65";

for (const [name, base] of [
	["a new Space", undefined],
	["an open one", health],
] as const)
	test(`the script answers about ${name} with plans that pass the host's checks`, () => {
		for (const request of ["A page for my walks", WALKS_ZH]) {
			const read = answer(request, base);
			if (read.is !== "plan") throw new Error(JSON.stringify(read));
			const checked = fitting(read.plan.def, {
				...(base && { base }),
				past: [],
				world,
			});
			if (!checked.ok) throw new Error(JSON.stringify(checked.faults));
			const again = answer(request, base, checked.def);
			if (again.is !== "plan") throw new Error(JSON.stringify(again));
			expect(again.plan.will).not.toBe(read.plan.will);
			expect(
				fitting(again.plan.def, { ...(base && { base }), past: [], world }).ok,
			).toBe(true);
		}
	});

test("it can ask back, take a page away, and come to nothing", () => {
	expect(answer("Can it do walks?").is).toBe("say");
	expect(answer("Do the impossible").is).toBe("wrong");
	const much = answer("Change a lot", health);
	if (much.is !== "plan") throw new Error(JSON.stringify(much));
	expect(much.plan.def.pages).toHaveLength(health.pages.length);
	expect(fitting(much.plan.def, { base: health, past: [], world }).ok).toBe(
		true,
	);
	const less = answer("Take away the last page", health);
	expect(less.is === "plan" && less.plan.drops).toEqual([
		health.pages.at(-1)?.name ?? "",
	]);
});
