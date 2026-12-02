import { describe, expect, test } from "bun:test";
import type { AgentTurnScope } from "../domain/ports.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import { legacyRows, testPlaces } from "../testing/team-places.ts";
import type { Agent, AgentGroup } from "./agent-store.ts";
import { runnerHomeOf } from "./helper-workspace.ts";

const agent = (fields: Partial<Agent> & { name: string }): Agent => ({
	displayName: fields.name,
	prompt: "p",
	avatarPrompt: "",
	status: "active",
	...fields,
});

/** A store of agents and groups, found by name, and where they are: a Discord channel each, and a room on `app`. */
function world(agents: Agent[], groups: AgentGroup[] = []) {
	const store = {
		agent: (name: string) => agents.find((a) => a.name === name),
		group: (name: string) => groups.find((g) => g.name === name),
	};
	const places = testPlaces({
		store,
		rows: () => legacyRows(agents, groups),
		rooms: () => ["app"],
	});
	return [store, places] as const;
}

const infra = agent({ name: "infra", displayName: "Infra", channelId: "10" });
const other = agent({ name: "other", displayName: "Other", channelId: "12" });
const knight = (origin: string) =>
	agent({
		name: "infra-1",
		displayName: "Scout",
		channelId: "11",
		parent: "infra",
		origin,
	});
/** The temp knight's conversations: its thread on Discord and its room on `app`. */
const knightScopes: AgentTurnScope[] = (
	["discord:11", "app:agent.infra-1"] as ChannelKey[]
).map((key) => ({ name: "infra-1", session: key, home: key }));

describe("the runner home of an agent's turns", () => {
	test("a temp knight's is the home its parent's turn had where it was made, in each of its conversations", () => {
		for (const [origin, home] of [
			["app:agent.infra", "app:agent.infra"],
			["discord:10", "discord:10"],
		] as const) {
			const [store, places] = world([infra, other, knight(origin)]);
			for (const scope of knightScopes)
				expect(runnerHomeOf(store, places, scope)).toBe(home);
		}
	});

	test("made in a group's room, it is its parent's home there, not the room's", () => {
		const crew: AgentGroup = {
			name: "crew",
			displayName: "Crew",
			members: ["infra", "other"],
			host: "infra",
			status: "active",
		};
		const [store, places] = world(
			[infra, other, knight("app:group.crew")],
			[crew],
		);
		expect(runnerHomeOf(store, places, knightScopes[0] as AgentTurnScope)).toBe(
			"app:agent.infra",
		);
	});

	test("any other agent's is its own home, the parent's included", () => {
		const [store, places] = world([infra, other, knight("app:agent.infra")]);
		for (const scope of [
			{ name: "other", session: "discord:12", home: "discord:12" },
			{ name: "infra", session: "app:agent.infra", home: "app:agent.infra" },
			{ name: "gone", session: "app:agent.gone", home: "app:agent.gone" },
		] as AgentTurnScope[])
			expect(runnerHomeOf(store, places, scope)).toBe(scope.home);
	});

	test("once the origin is gone, the temp knight works in its own home", () => {
		const archived = { ...infra, status: "archived" as const };
		const [store, places] = world([archived, other, knight("app:agent.infra")]);
		for (const scope of knightScopes)
			expect(runnerHomeOf(store, places, scope)).toBe(scope.home);
		const crew: AgentGroup = {
			name: "crew",
			displayName: "Crew",
			members: ["infra"],
			host: "infra",
			status: "archived",
		};
		const [inGroup, groupPlaces] = world(
			[infra, knight("app:group.crew")],
			[crew],
		);
		expect(
			runnerHomeOf(inGroup, groupPlaces, knightScopes[0] as AgentTurnScope),
		).toBe("discord:11");
		const [orphan, orphanPlaces] = world([knight("app:agent.infra")]);
		expect(
			runnerHomeOf(orphan, orphanPlaces, knightScopes[1] as AgentTurnScope),
		).toBe("app:agent.infra-1");
	});
});
