// The task conversations of the fixture (FIXTURE_TASKS=1) that a task's page is looked at with: one
// long enough to scroll back through, with more than one conversation, one whose turn ran out of
// time, and one whose knight asks to go on as a standing task.
import { SQL } from "bun";
import type { testHost } from "pi-roundtable/testing";

const TALKS: { title: string; assignee: string; talks: string[][] }[] = [
	{
		title: "Quarterly price list",
		assignee: "scout",
		talks: [
			["Collect the prices of both suppliers.", "blocks please"],
			[
				...Array.from(
					{ length: 32 },
					(_, at) => `Check supplier note ${at + 1} and tell me what changed.`,
				),
				"wide comparison of all months",
			],
		],
	},
	{
		title: "Museum opening hours",
		assignee: "archivist",
		talks: [["overtime: read every museum's page"]],
	},
	{
		title: "Monthly stock count",
		assignee: "archivist",
		talks: [["Count the shelves in the back room."]],
	},
];

export async function seedTaskTalks(
	host: Awaited<ReturnType<typeof testHost>>,
	database: string,
	owner: string,
): Promise<void> {
	const { AGENTS, IDENTITY, TASK_LEDGER } = await import("pi-roundtable");
	const { services } = host.context;
	const speaker = await services.get(IDENTITY).speakerFor(owner);
	const book = services.get(TASK_LEDGER).forOwner(speaker);
	const open = services.get(AGENTS).team.taskConversation;
	if (!open) throw new Error("the team has no task conversations");
	for (const { title, assignee, talks } of TALKS) {
		let task = await book.create({
			title,
			description: `Fixture task: ${title}.`,
			assignee,
		});
		for (const texts of talks) {
			task = await book.change(task, { kind: "newSession" });
			const id = task.sessions.at(-1)?.conversationId;
			if (!id) throw new Error("the task has no conversation");
			const session = await open(speaker, book, id);
			for (const text of texts) await session.run(text).catch(() => undefined);
		}
		if (title !== "Monthly stock count") continue;
		const request = await book.requestStanding?.({
			taskId: task.id,
			requestId: crypto.randomUUID(),
		});
		if (request) await review(database, request.id, task);
	}
}

/** The coordinator's review of the request, which it writes with a tool of its own. */
async function review(
	database: string,
	id: string,
	{ version, description }: { version: number; description: string },
): Promise<void> {
	const sql = new SQL(database);
	try {
		await sql`
			INSERT INTO ledger_standing_reviews (request_id, agent, generation, task_version, duplicate_check, document)
			VALUES (${id}, 'guide', '1', ${version}, 'No other task counts the stock.', ${description})`;
	} finally {
		await sql.close();
	}
}
