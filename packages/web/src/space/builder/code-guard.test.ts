import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import {
	balcony,
	balconyCode,
	balconyWith,
} from "../../../scripts/fixture-balcony.ts";
import type { SpaceChecker } from "../../options-types.ts";
import {
	answerFor,
	type BuilderHost,
	builderHost,
	uuid,
} from "../../testing/builder-host.ts";
import { FakeModel } from "../../testing/fake-completions.ts";
import { OWNER } from "../../testing/space-host.ts";
import { seedCode, seedSpace } from "../../testing/space-seed.ts";
import type { SpaceDef } from "../types.ts";

/** A page more, so that there is something to press for beside the custom part. */
const withPage = (def: SpaceDef): SpaceDef => ({
	...def,
	pages: [
		...def.pages,
		{
			id: "more",
			name: "More",
			main: ["words"],
			side: [],
			els: { words: { type: "Text", props: { text: "Water in the morning" } } },
		},
	],
});
const other = { ...balconyCode, js: `${balconyCode.js}\n// another one` };

/** Whatever a plan came to hold, and whoever wrote it there, this is what the swap goes by. */
describeDb("code that was not tried", () => {
	const broken: SpaceChecker = {
		check: async () => undefined,
		run: async () => {
			throw new Error("nothing runs here");
		},
	};
	for (const [name, checker] of [
		["with a checker that cannot run", broken],
		["without a checker", undefined],
	] as const)
		describe(name, () => {
			const team = uuid();
			let host: BuilderHost;
			beforeAll(async () => {
				host = await builderHost(
					{ team, spaces: { ...(checker && { checker }) } },
					new FakeModel(),
				);
				for (const code of [balconyCode, other])
					await seedCode(host.sql, { team, owner: OWNER }, code);
			}, 30_000);
			afterAll(() => host?.stop());

			/** A plan that he agrees to, and that holds this definition by the time he does. */
			const built = async (def: SpaceDef) => {
				const space = await seedSpace(host.sql, {
					team,
					owner: OWNER,
					defs: [balcony],
				});
				const page = withPage(balcony).pages[1];
				const { id } = await host.drawn(
					"A page for words",
					answerFor(balcony, {
						name: undefined,
						kinds: [],
						queries: {},
						pages: [{ keep: "pots" }, page],
						show: "more",
					}),
					space,
				);
				await host.sql`UPDATE web_space_turns
					SET body = jsonb_set(body, '{plan,def}', ${JSON.stringify(def)}::text::jsonb)
					WHERE id = ${id}`;
				await host.press("build", id);
				const plan = await host.settled(id, "live", "failed");
				const { version } = await host.view(space);
				return { state: plan.state, why: plan.why, version };
			};

			test("does not go live", async () => {
				expect(await built(withPage(balconyWith(other)))).toEqual({
					state: "failed",
					why: "no_tester",
					version: 1,
				});
			});
			test("nor does a part whose code is known and that asks for more", async () => {
				const def = withPage(structuredClone(balcony));
				const part = def.pages[0]?.els.plan;
				if (part) part.props.reads = ["waters", "week"];
				expect(await built(def)).toEqual({
					state: "failed",
					why: "no_tester",
					version: 1,
				});
			});
			test("and a part that is live as it stands is no reason to wait", async () => {
				expect(await built(withPage(balcony))).toEqual({
					state: "live",
					why: null,
					version: 2,
				});
			});
		});
});
