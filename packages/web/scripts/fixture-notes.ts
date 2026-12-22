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
		title: "看完的書",
		body: "1. 夜航\n2. 山屋的一年\n3. 茶與地圖\n\n想再讀一次《山屋的一年》，抄下第三章的天氣紀錄。",
		color: "stone",
	},
	{
		title: "Trip north",
		body: "Check the **train** first: https://www.example.com/timetable?from=here\n\n```steps\n- title: Book the hut\n  status: done\n- title: Pack\n  status: doing\n- title: Leave at nine\n```\n\n> [!NOTE]\n> The hut has no power.\n\n- [x] Boots\n- [ ] Lamp",
		color: "sky",
	},
	{
		body: "把書報室的訊息做成圖卡，每週一張就好，字不要多。",
		task: { title: "書報室圖卡", assignee: "scout" },
	},
	{
		title: "週末採買",
		body: "- [x] 咖啡豆\n- [ ] 貓砂\n- [ ] 檯燈燈泡（E27，暖色）\n- [ ] 寄出給印刷廠的包裹",
		color: "sage",
	},
	{
		title: "要問醫生",
		body: "最近三週的睡眠時間，還有早上手麻的狀況。上次開的藥剩兩顆。",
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
