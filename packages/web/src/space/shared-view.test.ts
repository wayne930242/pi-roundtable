// What is worked out of a definition for a person it is shared with, with no host around it.
import { expect, test } from "bun:test";
import { KEPT, opening } from "../testing/opening-space.ts";
import { checkDef } from "./definition.ts";
import { sharedView } from "./shared-view.ts";

test("he has the buttons that only open something on his pages, and no other", () => {
	expect(checkDef(opening, undefined, { runner: false })).toMatchObject({
		ok: true,
	});
	const { def } = sharedView(opening);
	const [now, later] = def.pages;
	expect(now?.main).toEqual(["more", "long", "again", "deeper", "box"]);
	expect(now?.side).toEqual(["go", "plan"]);
	expect(now?.els.more).toEqual({
		type: "Button",
		props: { about: "There is more", label: "More" },
		on: { press: { do: "set", at: "/ui/long", to: true } },
	});
	expect(now?.els.go?.on).toEqual({ press: { do: "page", page: "later" } });
	expect(now?.els.box?.children).toEqual(["box_text"]);
	expect(later).toEqual(opening.pages[1]);
	const presses = def.pages.flatMap(({ els }) =>
		Object.values(els).flatMap(({ on }) => on?.press?.do ?? []),
	);
	expect(presses.toSorted()).toEqual(["page", "set", "set", "set"]);
	expect(JSON.stringify(def)).not.toContain(KEPT);
});
