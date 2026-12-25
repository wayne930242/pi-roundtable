import { expect, test } from "bun:test";
import { agentRoomKey } from "pi-roundtable";
import { around } from "./around.ts";
import { worldOf } from "./builder/world.ts";
import { health } from "./example/health.ts";
import type { KnightHost } from "./knights.ts";
import type { SpaceDef } from "./types.ts";

const agent = (name: string, more: object = {}) => ({
	name,
	displayName: name.toUpperCase(),
	status: "active",
	...more,
});
const all = [
	agent("guide"),
	agent("gone", { status: "archived" }),
	agent("helper", { parent: "guide" }),
	agent("host"),
	agent("apart"),
	agent("door"),
];
const room = (name: string) => agentRoomKey("app", name);
const host = {
	surface: "app",
	agents: {
		directory: {
			agents: () => all,
			isFixedEntry: (name: string) => name === "door",
		},
		team: { coordinator: () => undefined },
	},
	registry: { isHostRoom: (key: string) => key === room("host") },
	excluded: async (key: string) => key === room("apart"),
	identity: { principal: async () => undefined },
} as unknown as KnightHost & Parameters<typeof worldOf>[0];

test("a page shows the names of the very knights that the Builder may name", async () => {
	const { knights } = await worldOf(host, "someone");
	expect(knights).toEqual([{ id: "guide", name: "GUIDE" }]);

	const [page] = health.pages;
	if (!page) throw new Error("no page");
	const names = all.map(({ name }) => name);
	const def: SpaceDef = {
		...health,
		pages: [
			{
				...page,
				main: names,
				side: [],
				els: Object.fromEntries(
					names.map((name) => [
						name,
						{
							type: "Button",
							props: { about: "Look", label: "Ask" },
							on: {
								press: {
									do: "task",
									agent: name,
									title: "Look",
									text: "Look.",
									reads: [],
								},
							},
						},
					]),
				),
			},
		],
	};
	const shown = await around(host, { view: async () => null }, "someone", def);
	expect(shown.knights).toEqual({
		...Object.fromEntries(names.map((name) => [name, null])),
		guide: "GUIDE",
	});
});
