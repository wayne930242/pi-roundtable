// What the guide did with the notes (FIXTURE_TASKS=1), for its cards in the guide's conversation: a
// changed list, a change far down a long one, a pin, one paragraph that the person rewrote since, a
// pile of twelve and, last, a run that posted nothing.
import { SQL } from "bun";
import type { Fields } from "../src/pocket/input.ts";
import { PocketStore } from "../src/pocket/store.ts";

const ROOM = "app:agent.guide";
const AGENT = "guide";
/** Apart enough that the times of a turn tell its order. */
const STEP_MS = 5;

const list = (count: number, name: string) =>
	Array.from({ length: count }, (_, at) => `- [ ] ${name} ${at + 1}`);

interface Turn {
	ask?: string;
	/** Without it the turn posted nothing. */
	reply?: string;
	caller?: string;
	notes: { old: Fields; next: Fields; since?: Fields }[];
}

const long = list(12, "Shelf");
const TURNS: Turn[] = [
	{
		ask: "Put the bread on the breakfast list.",
		reply: "It is on the list, and I set the time to eight.",
		notes: [
			{
				old: {
					title: "Breakfast on Sunday",
					body: "Start at nine.\n- [x] Eggs\n- [ ] Jam",
					color: "sage",
				},
				next: {
					body: "Start at eight.\n- [x] Eggs\n- [ ] Jam\n- [ ] Bread",
				},
			},
		],
	},
	{
		ask: "The ninth shelf is the one with the maps.",
		reply: "Noted. The phone numbers are on top now as well.",
		notes: [
			{
				old: { title: "Shelves to dust", body: long.join("\n"), color: "sky" },
				next: {
					body: long.with(8, "- [ ] The shelf with the maps").join("\n"),
				},
			},
			{
				old: { title: "Phone numbers", body: "The baker: 12 34" },
				next: { pinned: true },
			},
		],
	},
	{
		ask: "Make the opening line shorter.",
		reply: "Shorter now.",
		notes: [
			{
				old: {
					title: "Letter to the choir",
					body: "I am writing to you because the hall is free again.\nSee you soon.",
					color: "rose",
				},
				next: { body: "The hall is free again.\nSee you soon." },
				since: { body: "Good news: the hall is ours!\nSee you soon." },
			},
		],
	},
	{
		ask: "Give all the recipes a title.",
		reply: "All twelve have one.",
		notes: Array.from({ length: 12 }, (_, at) => ({
			old: { body: `Soup of day ${at + 1}, with bread.`, color: "stone" },
			next: { title: `Soup ${at + 1}` },
		})),
	},
	{
		caller: "Morning tidy",
		notes: [
			{
				old: { title: "Errands", body: "- [ ] Post office\n- [ ] Key" },
				next: { body: "- [ ] Post office before noon\n- [ ] Key" },
			},
		],
	},
];

/** Plays the turns one after the other, after what the conversation holds already. */
export async function seedActs(database: string, owner: string) {
	const sql = new SQL(database);
	try {
		const [scope] = await sql`
			SELECT team_id AS team, owner_id AS owner FROM web_pocket_notes LIMIT 1`;
		const store = new PocketStore(sql, scope, async () => undefined);
		const say = async (kind: "owner" | "agent", text: string) => {
			await sql`
				INSERT INTO web_room_messages (room, kind, principal_id, agent, author_name, text, created_at)
				VALUES (${ROOM}, ${kind}, ${kind === "owner" ? owner : null}, ${kind === "agent" ? AGENT : null},
					${kind === "agent" ? "Guide" : "Ada"}, ${text}, clock_timestamp())`;
			await Bun.sleep(STEP_MS);
		};
		for (const { ask, reply, caller = null, notes } of TURNS) {
			if (ask) await say("owner", ask);
			for (const { old, next, since } of notes) {
				const id = crypto.randomUUID();
				await store.save(id, { kind: "create", fields: old });
				await store.save(
					id,
					{ kind: "edit", version: 1, fields: next },
					{ id: crypto.randomUUID(), agent: AGENT, caller, place: ROOM },
				);
				if (since)
					await store.save(id, { kind: "edit", version: 2, fields: since });
			}
			await Bun.sleep(STEP_MS);
			if (reply) await say("agent", reply);
		}
	} finally {
		await sql.close();
	}
}
