import type { testHost } from "pi-roundtable/testing";
import type { WebConsoleOptions } from "../src/options-types.ts";
import { knightPlugin } from "./fixture-knight.ts";

// The task workspace of the fixture (FIXTURE_TASKS=1): a coordinator, a second fixed entry, and
// tasks in every section of the list, two of them with a conversation and one with a schedule.

export const tasksOn = process.env.FIXTURE_TASKS === "1";

/** The host's look and home, from LOOK, HOME_CHATS and FIXTURE_TASKS. */
export function fixtureAppearance(): Pick<WebConsoleOptions, "appearance"> {
	const look = (["camelot", "vellum"] as const).find(
		(one) => one === process.env.LOOK,
	);
	const chats = tasksOn || process.env.HOME_CHATS === "1";
	if (!look && !chats) return {};
	return {
		appearance: {
			...(look && { look }),
			...(chats && { home: "chats" as const }),
			...(tasksOn && { openCoordinator: true, pocket: true }),
		},
	};
}

/** The ledger, the knight that reads notes, and the entry beside the coordinator. */
export async function taskPlugins() {
	if (!tasksOn) return [];
	const { definePlugin, taskLedger } = await import("pi-roundtable");
	return [
		taskLedger({ campaigns: true }),
		await knightPlugin(),
		definePlugin({
			name: "fixture-entry",
			setup: () => ({
				seeds: [
					{
						name: "editor",
						displayName: "Editor",
						prompt: "You edit manuscripts.",
						avatarPrompt: "A sharp-eyed editor",
						fixedEntry: true,
					},
				],
			}),
		}),
	];
}

/** Makes the tasks, as the owner. */
export async function seedTasks(
	host: Awaited<ReturnType<typeof testHost>>,
	owner: string,
): Promise<void> {
	if (!tasksOn) return;
	const { IDENTITY, TASK_LEDGER } = await import("pi-roundtable");
	const { services } = host.context;
	const book = services
		.get(TASK_LEDGER)
		.forOwner(await services.get(IDENTITY).speakerFor(owner));

	// Enough of the past to fill its section, which stays folded until it is opened.
	for (let issue = 1; issue <= 24; issue += 1) {
		const task = await book.create({
			title: `Meeting notes ${issue}`,
			description: "Clean up the notes and send them round.",
			assignee: "archivist",
		});
		const done = await book.change(task, { kind: "complete" });
		if (issue % 3 === 0) await book.change(done, { kind: "archive" });
	}

	for (const [title, description] of [
		["Launch page copy", "Three versions of the headline, each with a reason."],
		["Venue comparison", "Three halls, their price and their dates."],
	] as const) {
		const task = await book.create({ title, description, assignee: "scout" });
		await book.change(task, { kind: "newSession" });
	}
	const guide = await book.create({
		title: "Reading group outline",
		description: "Outline the second chapter for the reading group.",
		assignee: "scout",
		work: {},
	});
	await book.startDraft(guide, {
		requestId: crypto.randomUUID(),
		recheck: async () => undefined,
		veto: () => false,
	});
	// More words than any row or header has room for.
	await book.create({
		title:
			"Reading list, speakers, venues and sign-up page of the first quarter, all in one proposal that can be sent as it is",
		description: `${"Every meeting names its topic, its pages and its speaker. ".repeat(12)}https://example.com/${"an-address-without-a-break-".repeat(6)}`,
		assignee: "archivist",
	});
	await book.create({
		title: "Newsletter archive",
		description: "Sort last year's issues by topic.",
	});

	const watch = await book.create({
		title: "Weekly source check",
		description: "Read the watched sources and report what changed.",
		assignee: "archivist",
		work: {},
	});
	const request = await book.requestStanding?.({
		taskId: watch.id,
		requestId: crypto.randomUUID(),
	});
	if (request)
		await book.confirmStanding?.({
			id: request.id,
			version: request.version,
			taskId: watch.id,
			taskVersion: watch.version,
			source: null,
			assignee: "archivist",
			document: watch.description,
			schedules: [{ kind: "weekly", time: "09:00", weekdays: ["mon"] }],
		});
}
