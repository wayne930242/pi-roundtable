import { describe, expect, test } from "bun:test";
import type { AgentTurnScope } from "../domain/ports.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import { legacyRows, testPlaces } from "../testing/team-places.ts";
import type { Agent, AgentGroup } from "./agent-store.ts";
import { ownersOnlyConversation, runnerHomeOf } from "./helper-workspace.ts";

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
		// A group's stored place keeps its row while the group is archived; the place is still gone.
		const stored: AgentGroup = { ...crew, channelId: "20" };
		const [inStored, storedPlaces] = world(
			[infra, knight("discord:20")],
			[stored],
		);
		for (const scope of knightScopes)
			expect(runnerHomeOf(inStored, storedPlaces, scope)).toBe(scope.home);
		// A deleted group leaves no owner of its place at all.
		const [deleted, deletedPlaces] = world([infra, knight("discord:20")]);
		for (const scope of knightScopes)
			expect(runnerHomeOf(deleted, deletedPlaces, scope)).toBe(scope.home);
		const [orphan, orphanPlaces] = world([knight("app:agent.infra")]);
		expect(
			runnerHomeOf(orphan, orphanPlaces, knightScopes[1] as AgentTurnScope),
		).toBe("app:agent.infra-1");
	});
});

/** The surfaces of `world`: `app` declares its agent rooms the owners' alone, as the web app does. */
const surfaces = (declared: readonly string[] = ["app"]) => ({
	of: (key: ChannelKey) => {
		const surface = key.slice(0, key.indexOf(":"));
		return declared.includes(surface)
			? ({ surface, agentRoomsOwnersOnly: true } as never)
			: ({ surface } as never);
	},
});

describe("an agent's conversation only the owners reach", () => {
	const at = (name: string, key: string): AgentTurnScope => ({
		name,
		session: key as ChannelKey,
		home: key as ChannelKey,
	});

	test("is its own room on a surface of rooms, which serves the owners alone", () => {
		const [store, places] = world([infra, other]);
		expect(
			ownersOnlyConversation(
				store,
				places,
				surfaces(),
				at("infra", "app:agent.infra"),
			),
		).toBe(true);
		// Another agent's room is not this agent's own; a Discord channel's people are the server's to say.
		expect(
			ownersOnlyConversation(
				store,
				places,
				surfaces(),
				at("infra", "app:agent.other"),
			),
		).toBe(false);
		expect(
			ownersOnlyConversation(
				store,
				places,
				surfaces(),
				at("infra", "discord:10"),
			),
		).toBe(false);
		// A key of the room's shape on a surface that is no room's is not one.
		expect(
			ownersOnlyConversation(
				store,
				places,
				surfaces(),
				at("infra", "web:agent.infra"),
			),
		).toBe(false);
	});

	test("is no room on a surface that does not declare its agent rooms the owners' alone", () => {
		const [store, places] = world([infra, other]);
		const room = at("infra", "app:agent.infra");
		expect(ownersOnlyConversation(store, places, surfaces([]), room)).toBe(
			false,
		);
		expect(ownersOnlyConversation(store, places, undefined, room)).toBe(false);
	});

	test("is never a group's room or seat, a room of several", () => {
		const crew: AgentGroup = {
			name: "crew",
			displayName: "Crew",
			members: ["infra", "other"],
			host: "infra",
			status: "active",
		};
		const [store, places] = world([infra, other], [crew]);
		expect(
			ownersOnlyConversation(
				store,
				places,
				surfaces(),
				at("infra", "app:group.crew"),
			),
		).toBe(false);
		expect(
			ownersOnlyConversation(store, places, surfaces(), {
				name: "infra",
				group: "crew",
				session: "agentgroup:app.group.crew.infra" as ChannelKey,
				home: "app:agent.infra" as ChannelKey,
			}),
		).toBe(false);
	});

	test("is a temp knight's room while the conversation it was made in is its parent's room", () => {
		const room = at("infra-1", "app:agent.infra-1");
		for (const [origin, alone] of [
			["app:agent.infra", true],
			["discord:10", false],
			["app:group.crew", false],
		] as const) {
			const crew: AgentGroup = {
				name: "crew",
				displayName: "Crew",
				members: ["infra"],
				host: "infra",
				status: "active",
			};
			const [store, places] = world([infra, knight(origin)], [crew]);
			expect(ownersOnlyConversation(store, places, surfaces(), room)).toBe(
				alone,
			);
			// Its Discord thread is a Discord channel's.
			expect(
				ownersOnlyConversation(
					store,
					places,
					surfaces(),
					at("infra-1", "discord:11"),
				),
			).toBe(false);
		}
		// Once that conversation is gone, the temp knight works in its own room, which is the owners'.
		const archived = { ...infra, status: "archived" as const };
		const [store, places] = world([archived, knight("discord:10")]);
		expect(ownersOnlyConversation(store, places, surfaces(), room)).toBe(true);
	});
});
