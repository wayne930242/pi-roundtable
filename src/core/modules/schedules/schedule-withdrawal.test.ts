import { expect, test } from "bun:test";
import { withdrawn } from "../../routing/withdrawal.ts";
import { versioned } from "./schedule-occurrences.ts";
import type { Schedule } from "./schedule-store.ts";
import { watchSchedule } from "./schedule-withdrawal.ts";
import { scheduledTurn } from "./scheduled-turn-text.ts";

const next = new Date("2026-01-02T08:00:00Z");
const schedule = (change: Partial<Schedule> = {}): Schedule => ({
	id: 1,
	channel: "desk:1",
	target: "owner",
	title: "Numbers",
	prompt: "Read them.",
	recurrence: {
		kind: "every",
		time: "08:00",
		everyDays: 1,
		startDate: "2026-01-01",
	},
	nextRun: new Date("2026-01-01T08:00:00Z"),
	createdById: "ada",
	createdByName: "Ada",
	createdTier: "owner",
	createdAt: new Date("2026-01-01T00:00:00Z"),
	...change,
});
const reason = (claimed: Schedule) =>
	withdrawn(scheduledTurn(claimed, next, "ada"));

test("a store that cannot be asked lets the run start", async () => {
	const claimed = schedule();
	watchSchedule(claimed, next, {});
	expect(await reason(claimed)).toBeUndefined();
});

test("a store that keeps no revisions tells a cancelled and a paused schedule, not a changed one", async () => {
	const claimed = schedule();
	let live: Schedule | undefined = schedule({ prompt: "Something else." });
	watchSchedule(claimed, next, { get: async () => live });
	expect(await reason(claimed)).toBeUndefined();
	live = schedule({ paused: true });
	expect(await reason(claimed)).toContain("paused");
	live = undefined;
	expect(await reason(claimed)).toContain("cancelled");
});

test("a consumed one-time schedule is never asked for, and a revision tells a change", async () => {
	const consumed = versioned(schedule(), "a");
	watchSchedule(consumed, undefined, { get: async () => undefined });
	expect(await reason(consumed)).toBeUndefined();
	const claimed = versioned(schedule(), "a");
	watchSchedule(claimed, next, { get: async () => versioned(schedule(), "b") });
	expect(await reason(claimed)).toContain("changed");
});
