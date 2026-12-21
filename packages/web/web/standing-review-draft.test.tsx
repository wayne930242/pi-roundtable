import { expect, test } from "bun:test";
import { tapFrame } from "./lib/frame-taps.ts";
import {
	confirm,
	draftBoard,
	every,
	exact,
	monthly,
	once,
	open,
	posts,
	proposal,
	weekly,
} from "./standing-draft-fixture.tsx";

const board = draftBoard();
const { button, click, field, fill, boot } = board;
test("the owner's edits survive refresh and reopening; one decision sends the edited slot order and assignee", async () => {
	await boot(proposal);
	expect(field("assignee").value).toBe("proof");
	expect(field("kind").value).toBe("monthly-last-weekday");
	expect(field("weekday").value).toBe("fri");
	expect(field("time").value).toBe("16:00");
	expect(field("date").value).toBe(once.date);
	expect(field("date", 1).value).toBe(every.startDate);
	expect(field("interval").value).toBe("2");
	expect(
		board.page.container.querySelectorAll(".standing-days input:checked"),
	).toHaveLength(2);
	await fill("document", "Owner duties");
	await fill("assignee", "scribe");
	await fill("time", "17:30");
	await fill("date", "2099-06-02");
	await board.page.act(() => tapFrame({ type: "changed" }));
	await click("Standing request");
	await click(open);
	expect(field("document").value).toBe("Owner duties");
	expect(field("assignee").value).toBe("scribe");
	expect(field("time").value).toBe("17:30");
	expect(posts).toEqual([]);
	await board.page.act(() => {
		const b = button(confirm);
		b?.click();
		b?.click();
	});
	expect(posts).toEqual([
		{
			path: `${exact}/confirm`,
			body: {
				version: 2,
				taskVersion: 4,
				source: null,
				document: "Owner duties",
				assignee: "scribe",
				schedules: [
					{ ...monthly, time: "17:30" },
					{ kind: "once", time: once.time, date: "2099-06-02" },
					weekly,
					every,
				],
			},
		},
	]);
});

test("phone: a deleted suggestion never falls back to the current knight", async () => {
	await boot({ ...proposal, assignee: "gone" }, 390);
	expect(field("assignee").value).toBe("");
	expect(board.page.container.textContent).toContain(
		"That rule is no longer available",
	);
	expect(button(confirm)?.disabled).toBe(true);
	expect(posts).toEqual([]);
	await fill("assignee", "proof");
	await click(confirm);
	expect(posts).toHaveLength(1);
	expect(posts[0]?.body).toMatchObject(proposal);
});

test("a past review keeps its author but a now-fixed nominee cannot be confirmed", async () => {
	await boot(proposal, 1440, undefined, true);
	expect(board.page.container.textContent).toContain("Draft by Coordinator");
	expect(field("assignee").value).toBe("");
	expect(
		[...field("assignee").querySelectorAll("option")].map((el) => el.value),
	).toEqual(["", "scribe"]);
	expect(button(confirm)?.disabled).toBe(true);
	expect(posts).toEqual([]);
});

test("legacy reviews keep manual timing, never parse the original free text", async () => {
	await boot({});
	expect(field("assignee").value).toBe("scribe");
	expect(field("kind").value).toBe("");
	expect(field("time").value).toBe("");
	expect(button(confirm)?.disabled).toBe(true);
	expect(posts).toEqual([]);
});
