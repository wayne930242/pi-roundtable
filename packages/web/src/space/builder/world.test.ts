import { expect, test } from "bun:test";
import { agentRoomKey } from "pi-roundtable";
import { worldOf } from "./world.ts";

test("a Space may name the active knights he can talk to, and no other", async () => {
	const agent = (name: string, more: object = {}) => ({
		name,
		displayName: name.toUpperCase(),
		status: "active",
		...more,
	});
	const room = (name: string) => agentRoomKey("app", name);
	const world = await worldOf(
		{
			surface: "app",
			agents: {
				team: { coordinator: () => "guide" },
				directory: {
					agent: (name: string) => agent(name),
					agents: () => [
						agent("guide"),
						agent("gone", { status: "archived" }),
						agent("helper", { parent: "guide" }),
						agent("host"),
						agent("apart"),
					],
				},
			},
			registry: { isHostRoom: (key: string) => key === room("host") },
			excluded: async (key: string) => key === room("apart"),
			identity: { principal: async () => undefined },
		} as unknown as Parameters<typeof worldOf>[0],
		"someone",
	);
	expect(world).toEqual({
		sources: {},
		knights: [{ id: "guide", name: "GUIDE" }],
		schedules: [],
		coordinator: "GUIDE",
	});
});
