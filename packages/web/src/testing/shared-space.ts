import type { SQL } from "bun";
import { IDENTITY } from "pi-roundtable";
import type { SpaceDef } from "../space/types.ts";
import { OWNER, type SpaceHost } from "./space-host.ts";
import { seedRecords, seedSeries, seedSpace } from "./space-seed.ts";

/** Stands in all that a person the Space is shared with must never be sent, and in nothing else. */
export const HIDDEN = "zz-hidden";

/** A Space with something of everything that is not for a person it is shared with. */
export const diaryOf = (schedule: string): SpaceDef => ({
	v: 1,
	kinds: [
		{
			id: "walk",
			name: "Walk",
			show: "{km} km",
			flag: { label: "Far", any: [{ f: "km", op: "gt", v: 11 }] },
			fields: [
				{ id: "km", name: "Distance", type: "number", unit: "km" },
				{ id: "place", name: "Place", type: "text", optional: true },
			],
		},
		{
			id: "night",
			name: "Night",
			show: "{hours} h, {dream}",
			fields: [
				{ id: "hours", name: "Hours", type: "number" },
				{ id: "dream", name: `Dream ${HIDDEN}`, type: "text", optional: true },
			],
		},
		{
			id: "worry",
			name: `Worry ${HIDDEN}`,
			show: "{what}",
			fields: [{ id: "what", name: `What ${HIDDEN}`, type: "text" }],
		},
	],
	queries: {
		km_all: { from: "walk", pick: "sum", of: "km" },
		km_far: {
			from: "walk",
			all: [{ f: "place", op: "ne", v: HIDDEN }],
			pick: "count",
		},
		walks: { from: "walk", pick: "rows" },
		nights: { from: "night", pick: "rows", limit: 100 },
		steps: { from: "source:watch.steps", days: 7, pick: "rows", order: "old" },
		zz_hidden_unused: { from: "worry", pick: "rows" },
		zz_hidden_mine: { from: "worry", pick: "last" },
		zz_hidden_button: { from: "worry", pick: "count" },
	},
	pages: [
		{
			id: "today",
			name: "Today",
			main: ["nums", "far", "mine", "mine_steps", "tabs", "ask_box"],
			side: ["entry", "ask", "again", "plan"],
			els: {
				nums: {
					type: "Numbers",
					props: { lead: "km_all", rest: [], refresh: "watch" },
				},
				far: {
					type: "Text",
					props: { text: "Kept up well" },
					visible: { $state: "/data/km_far/value", gt: 0 },
				},
				mine: {
					type: "Text",
					props: {
						title: HIDDEN,
						// biome-ignore lint/suspicious/noTemplateCurlyInString: filled in when the page is drawn
						text: { $template: "${/data/zz_hidden_mine/text}" },
					},
					visible: { $state: "/me/owner", eq: true },
				},
				// Its owner alone can ask for so many days of what the other one sees too.
				mine_steps: {
					type: "Chart",
					props: { form: "bars", query: "steps", ranges: [7, 90] },
					visible: { $state: "/me/owner", eq: true },
				},
				tabs: {
					type: "Tabs",
					props: { names: [`First ${HIDDEN}`, "Steps", "Theirs"] },
					children: ["tab_ask", "tab_steps", "tab_theirs"],
				},
				tab_ask: {
					type: "Button",
					props: { about: HIDDEN, label: HIDDEN },
					on: { press: { do: "ask", text: HIDDEN } },
				},
				tab_steps: {
					type: "Chart",
					props: { form: "bars", query: "steps", ranges: [7, 30] },
				},
				tab_theirs: {
					type: "Text",
					props: { text: "Shared with you" },
					visible: { $state: "/me/owner", eq: false },
				},
				ask_box: {
					type: "Section",
					props: { title: `Ask ${HIDDEN}` },
					children: ["fetch"],
				},
				fetch: {
					type: "Button",
					props: { about: HIDDEN, label: HIDDEN },
					on: { press: { do: "refresh", source: "watch" } },
				},
				entry: { type: "Entry", props: { title: "Note it", kinds: ["walk"] } },
				ask: {
					type: "Button",
					props: { about: HIDDEN, label: HIDDEN },
					on: {
						press: {
							do: "task",
							agent: "health",
							title: HIDDEN,
							text: HIDDEN,
							reads: ["zz_hidden_button"],
						},
					},
				},
				again: { type: "Schedule", props: { schedule } },
				plan: {
					type: "Entry",
					props: { title: HIDDEN, kinds: ["worry"] },
					visible: { $state: "/me/owner", eq: true },
				},
			},
		},
		{
			id: "log",
			name: "Log",
			main: ["walk_table", "nights_list"],
			side: [],
			els: {
				walk_table: {
					type: "Table",
					props: { queries: ["walks"], columns: ["when", "text"] },
				},
				nights_list: {
					type: "Stack",
					props: {},
					repeat: { query: "nights" },
					children: ["night_line"],
				},
				night_line: {
					type: "Text",
					props: {
						// biome-ignore lint/suspicious/noTemplateCurlyInString: filled in when the page is drawn
						text: { $template: "${/data/nights/row/hours} hours" },
					},
				},
			},
		},
	],
});

/** The principal of a login that has been here. */
export async function personOf(
	host: Pick<SpaceHost, "config" | "services">,
	name: string,
): Promise<string> {
	await host.config(name);
	const id = await host.services.get(IDENTITY).principalOf(`space:${name}`);
	if (!id) throw new Error(`nobody knows ${name}`);
	return id;
}

export const shareWith = async (
	sql: SQL,
	{ team, space, person }: { team: string; space: string; person: string },
): Promise<void> => {
	await sql`INSERT INTO web_space_shares (team_id, owner_id, space_id, person_id)
		VALUES (${team}, ${OWNER}, ${space}, ${person})`;
};

/** The diary in a host's database, with records of its owner and of a knight. */
export async function seedDiary(
	{ sql, team }: Pick<SpaceHost, "sql" | "team">,
	schedule: string,
): Promise<{ space: string; walk: string }> {
	const space = await seedSpace(sql, {
		team,
		owner: OWNER,
		defs: [diaryOf(schedule)],
		name: "Diary",
	});
	const whose = { team, owner: OWNER, space };
	const [walk = ""] = await seedRecords(sql, whose, [
		{
			kind: "walk",
			at: "2026-12-01T08:00:00Z",
			vals: { km: 12, place: HIDDEN },
			by: { id: "knight:health", name: `Nurse ${HIDDEN}` },
		},
		{
			kind: "night",
			at: "2026-12-01T07:00:00Z",
			vals: { hours: 7, dream: HIDDEN },
		},
		{ kind: "worry", at: "2026-12-01T09:00:00Z", vals: { what: HIDDEN } },
	]);
	const day = new Date().toISOString().slice(0, 10);
	await seedSeries(sql, whose, "source:watch.steps", [{ day, value: 7420 }]);
	return { space, walk };
}
