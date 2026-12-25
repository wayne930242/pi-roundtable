// What is worked out of a definition for a person it is shared with, with no host around it.
import { expect, test } from "bun:test";
import { KEPT, opening } from "../testing/opening-space.ts";
import { checkDef } from "./definition.ts";
import { sharedView, shownSchedule } from "./shared-view.ts";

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

test("of how a schedule ended he has the plain kind, and no word that came with it", () => {
	const told = (lastStatus: string) =>
		shownSchedule({
			title: "Look",
			nextRun: "2026-12-26T07:00:00.000Z",
			lastRun: "2026-12-25T07:00:00.000Z",
			lastStatus,
			agent: "health",
		} as unknown as Parameters<typeof shownSchedule>[0])?.lastStatus;
	for (const [status, plain] of [
		["ran", "ran"],
		["running", "running"],
		["woken by precheck; ran", "ran"],
		[`skipped by precheck (${KEPT})`, "skipped by precheck"],
		[`skipped: ${KEPT}`, "skipped: "],
		[`failed: ${KEPT}`, "failed: "],
		[`precheck failed (${KEPT}), woke; failed: ${KEPT}`, "failed: "],
		// One that this host does not know yet tells nothing.
		[`${KEPT} by a newer host`, undefined],
	] as const)
		expect([status, told(status)]).toEqual([status, plain]);
});
