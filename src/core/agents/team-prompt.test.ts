import { describe, expect, test } from "bun:test";
import type { AgentTurnScope } from "../domain/ports.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import { TEST_OWNER } from "../testing/owner.ts";
import { legacyRows, testPlaces } from "../testing/team-places.ts";
import type { Agent } from "./agent-store.ts";
import type { AgentTeamOptions } from "./team-options.ts";
import { teamSystemPrompt } from "./team-prompt.ts";

const agent = (fields: Partial<Agent> & { name: string }): Agent => ({
	displayName: fields.name,
	prompt: "p",
	avatarPrompt: "",
	status: "active",
	...fields,
});
const infra = agent({ name: "infra", displayName: "Infra", channelId: "10" });

const at = (key: string): AgentTurnScope => ({
	name: "infra",
	session: key as ChannelKey,
	home: key as ChannelKey,
});

describe("an agent's prompt on a host with a runner", () => {
	test("says its tools run in the container, except in a conversation only the owners reach", () => {
		const agents = [infra];
		const store = {
			agent: (name: string) => agents.find((a) => a.name === name),
		};
		const places = testPlaces({
			store: { ...store, group: () => undefined },
			rows: () => legacyRows(agents),
			rooms: () => ["app"],
		});
		// The web app's surface says its agent rooms are the owners' alone.
		const declared = { surface: "app", agentRoomsOwnersOnly: true };
		const surfaces = {
			of: (key: ChannelKey) => (key.startsWith("app:") ? declared : undefined),
		};
		// SAFETY: the prompt reads only these options for an agent outside a group.
		const options = {
			store,
			places,
			surfaces,
			workDir: "/srv/work",
			sharedPrompt: "Shared rules.",
			owner: TEST_OWNER,
			runner: true,
		} as unknown as AgentTeamOptions;
		const turns = {
			speakerOf: () => undefined,
			turnChannel: (scope: AgentTurnScope) => scope.session,
		};
		const container = "Your shell and file tools run in an isolated container";
		expect(teamSystemPrompt(options, turns, false, at("discord:10"))).toContain(
			container,
		);
		const room = teamSystemPrompt(options, turns, false, at("app:agent.infra"));
		expect(room).not.toContain(container);
		expect(room).toContain("/srv/work");
		// A room surface that does not say so is taken to let others in.
		const undeclared = {
			...options,
			surfaces: { of: () => ({ surface: "app" }) },
		};
		expect(
			teamSystemPrompt(
				undeclared as unknown as AgentTeamOptions,
				turns,
				false,
				at("app:agent.infra"),
			),
		).toContain(container);
	});
});
