// What the task column needs beyond the tasks themselves (FIXTURE_TASKS=1): conversations with
// something unread, one that waits for its first message, one task that asks a question and one that
// works, and enough of the past to page through.
import { SQL } from "bun";
import type { testHost } from "pi-roundtable/testing";
import { seedActs } from "./fixture-acts.ts";
import { reviewOn } from "./fixture-check.ts";
import { seedTaskTalks } from "./fixture-talks.ts";
import { tasksOn } from "./fixture-tasks.ts";

const RESTART = "Conversation started over";

interface Talk {
	name: string;
	author: string;
	text: string;
	days: number;
	/** Days since each earlier conversation in the same room, oldest first. */
	earlier?: number[];
}
/** Rooms of the extra agents. The first four stay among the recent ones; the last is too old for it. */
const TALKS: Talk[] = [
	{
		name: "mason",
		author: "Mason",
		text: "The two arches are measured. The left one needs a new keystone.",
		days: 0.2,
		earlier: [44, 21],
	},
	{
		name: "cook",
		author: "Cook",
		text: "Here is the menu for twelve, with **two** dishes that can be made the day before and a list of everything to buy.",
		days: 3,
		earlier: [90, 61, 35, 12],
	},
	{ name: "nurse", author: "Nurse", text: "All stocked up again.", days: 9 },
	{
		name: "pilot",
		author: "Pilot",
		text: "The route over the lake saves twenty minutes.",
		days: 26,
	},
	{ name: "smith", author: "Smith", text: "The hinges are done.", days: 47 },
];

/** Writes the knights' conversations, and leaves two of them unread. */
async function seedTalks(database: string, owner: string): Promise<void> {
	const sql = new SQL(database);
	try {
		const write = (
			room: string,
			kind: "agent" | "system",
			{ name, author }: Talk,
			text: string,
			days: number,
		) => sql`
			INSERT INTO web_room_messages (room, kind, agent, author_name, text, created_at)
			VALUES (${room}, ${kind}, ${kind === "agent" ? name : null},
				${kind === "agent" ? author : "App"}, ${text}, now() - make_interval(secs => ${days * 86_400}))`;
		for (const talk of TALKS) {
			const room = `app:agent.${talk.name}`;
			for (const days of talk.earlier ?? []) {
				await write(room, "agent", talk, "That settles this one.", days);
				await write(room, "system", talk, RESTART, days - 0.1);
			}
			await write(room, "agent", talk, talk.text, talk.days);
		}
		for (const [room, seen] of [
			["app:agent.mason", 1],
			["app:agent.scout", 1],
		] as const)
			await sql`
				INSERT INTO web_room_reads (principal_id, room, last_read_id)
				SELECT ${owner}, room, max(id) - ${seen} FROM web_room_messages
				WHERE room = ${room} GROUP BY room
				ON CONFLICT (room, principal_id) DO UPDATE SET last_read_id = EXCLUDED.last_read_id`;
	} finally {
		await sql.close();
	}
}

type Host = Awaited<ReturnType<typeof testHost>>;

/** Everything of the column that the tasks alone do not give. */
export async function seedColumn(
	host: Host,
	database: string,
	owner: string,
): Promise<void> {
	if (!tasksOn) return;
	const { SCHEDULES } = await import("pi-roundtable");
	await host.context.services.get(SCHEDULES).create({
		channel: "app:agent.baker",
		target: "baker",
		title: "Weekly order",
		prompt: "List what to order for the week.",
		recurrence: { kind: "weekly", time: "08:00", weekdays: ["fri"] },
		nextRun: new Date(Date.now() + 5 * 86_400_000),
		createdById: owner,
		createdByName: "Ada",
		createdTier: "owner",
	});
	await seedTalks(database, owner);
	// The rest starts tasks, which a host that checks them first does not.
	if (reviewOn) return;
	await startTasks(host, owner);
	await seedTaskTalks(host, database, owner);
	await seedActs(host, database, owner);
}

/** One task that waits for an answer and one its knight works on. Their turns end with the fixture. */
async function startTasks(host: Host, owner: string): Promise<void> {
	const { AGENTS, IDENTITY, TASK_LEDGER } = await import("pi-roundtable");
	const { services } = host.context;
	const speaker = await services.get(IDENTITY).speakerFor(owner);
	const book = services.get(TASK_LEDGER).forOwner(speaker);
	const open = services.get(AGENTS).team.taskConversation;
	if (!open) throw new Error("the team has no task conversations");
	for (const [title, text] of [
		["Backup location", "ask me which region the copies go to"],
		["Harbour survey", "survey the harbour slowly"],
	] as const) {
		const task = await book.create({
			title,
			description: `Fixture task: ${text}.`,
			assignee: "scout",
		});
		const begun = await book.change(task, { kind: "newSession" });
		const id = begun.sessions.at(-1)?.conversationId;
		if (!id) throw new Error("the task has no conversation");
		const session = await open(speaker, book, id);
		void session.run(text).catch((failure: unknown) => {
			console.warn(`${title} ended:`, failure);
		});
	}
}
