import { tasksOn } from "./fixture-tasks.ts";

// The notebook of the fixture (FIXTURE_TASKS=1): papers of every colour, a list, a note with
// blocks, one that is archived and one that became a task. FIXTURE_NOTES adds that many more.

const MORE = Number(process.env.FIXTURE_NOTES ?? 0);

interface Seed {
	title?: string;
	body: string;
	color?: string;
	pinned?: boolean;
	archived?: true;
	task?: { title: string; assignee: string | null };
}

const NOTES: Seed[] = [
	{
		title: "Old address book",
		body: "Moved to the new list.",
		color: "stone",
		archived: true,
	},
	{
		title: "Books I finished",
		body: "1. Night flight\n2. A year in the hut\n3. Tea and maps\n\nRead the second one again and copy the weather log of chapter three.",
		color: "stone",
	},
	{
		title: "Trip north",
		body: "Check the **train** first: https://www.example.com/timetable?from=here\n\n```steps\n- title: Book the hut\n  status: done\n- title: Pack\n  status: doing\n- title: Leave at nine\n```\n\n> [!NOTE]\n> The hut has no power.\n\n- [x] Boots\n- [ ] Lamp",
		color: "sky",
	},
	{
		body: "Turn the reading room's news into one picture a week, with few words.",
		task: { title: "Reading room pictures", assignee: "scout" },
	},
	{
		title: "Weekend shopping",
		body: "- [x] Coffee beans\n- [ ] Cat litter\n- [ ] A bulb for the desk lamp (E27, warm)\n- [ ] Send the parcel to the printer",
		color: "sage",
	},
	{
		title: "Ask the doctor",
		body: "Hours of sleep in the last three weeks, and the numb hand in the morning. Two pills left.",
		color: "rose",
		pinned: true,
	},
];

/** Writes the notes through the app's own API, as the owner. */
export async function seedNotes(origin: string): Promise<void> {
	if (!tasksOn) return;
	const send = async (path: string, method: string, body?: object) => {
		const answer = await fetch(`${origin}/console/api/pocket/${path}`, {
			method,
			headers: { origin, "content-type": "application/json" },
			...(body && { body: JSON.stringify(body) }),
		});
		if (!answer.ok) throw new Error(`notes: ${answer.status}`);
	};
	const more = Array.from(
		{ length: MORE },
		(_, n): Seed => ({
			body: `Thought ${n + 1}. ${"One more line of it. ".repeat(n % 7)}`,
			color: ["vellum", "sage", "sky", "stone"][n % 4] ?? "vellum",
		}),
	);
	for (const { archived, task, ...words } of [...more, ...NOTES]) {
		const id = crypto.randomUUID();
		await send(id, "PUT", words);
		if (archived) await send(`${id}/archive`, "POST");
		if (task)
			await send(`${id}/task`, "POST", {
				...task,
				requestId: crypto.randomUUID(),
				description: words.body,
			});
	}
}
