import { afterEach, expect, test } from "bun:test";
import type { ChatInputCommandInteraction } from "discord.js";
import type { Schedule } from "../modules/schedules/schedule-store.ts";
import type { ScheduleStore } from "../plugin-api/services.ts";
import { useTestLocale } from "../testing/locale.ts";
import { ScheduleCommands } from "./schedule-commands.ts";

afterEach(() => useTestLocale());

const due = new Date("2026-12-01T00:00:00Z");
const schedule = (id: number, paused?: true): Schedule => ({
	id,
	channel: "discord:900000000000000002",
	target: "guide",
	title: `Check ${id}`,
	prompt: "Read the list.",
	recurrence: {
		kind: "every",
		time: "08:00",
		everyDays: 1,
		startDate: "2026-01-01",
	},
	nextRun: due,
	createdById: "ada",
	createdByName: "Ada",
	createdTier: "owner",
	createdAt: due,
	...(paused && { paused }),
});

/** What the owner reads of these schedules, one text for each. */
async function listed(...schedules: Schedule[]): Promise<string[]> {
	const replies: string[] = [];
	await new ScheduleCommands(
		{ all: async () => schedules } as unknown as ScheduleStore,
		(target) => target,
	).command({
		options: { getSubcommand: () => "list" },
		editReply: async (payload: unknown) =>
			void replies.push(JSON.stringify(payload)),
		followUp: async (payload: unknown) =>
			void replies.push(JSON.stringify(payload)),
	} as unknown as ChatInputCommandInteraction);
	const text = replies.join("\n");
	return schedules.map(({ id }) => {
		const from = text.indexOf(`#${id} `);
		const to = text.indexOf(`#${id + 1} `, from);
		return text.slice(from, to < 0 ? undefined : to);
	});
}

for (const [locale, place] of [
	["en", "a task conversation"],
	["zh-TW", "\u4efb\u52d9\u5c0d\u8a71"],
] as const)
	test(`a task's schedule shows no channel key, in ${locale}`, async () => {
		useTestLocale({ locale });
		const channel = `agenttask:${crypto.randomUUID()}` as const;
		const [text] = await listed({ ...schedule(1), channel });
		expect(text).toContain(place);
		expect(text).not.toContain("agenttask");
	});

for (const [locale, says, next] of [
	["en", "paused", "next run"],
	["zh-TW", "\u5df2\u66ab\u505c", "\u4e0b\u6b21"],
] as const)
	test(`the list says which schedules are paused, and no next run for them, in ${locale}`, async () => {
		useTestLocale({ locale });
		const [paused, running] = await listed(schedule(1, true), schedule(2));
		expect(paused).toContain(says);
		expect(paused).toContain("08:00");
		expect(paused).not.toContain(next);
		expect(paused).not.toContain("<t:");
		expect(running).toContain(next);
		expect(running).not.toContain(says);
	});
