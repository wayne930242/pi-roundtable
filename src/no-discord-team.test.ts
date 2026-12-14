import { afterEach, expect, test } from "bun:test";
import type { InboundMessage } from "./core/contract/channels.ts";
import type { AgentRuntime } from "./core/contract/runtime.ts";
import type { ChatSurface } from "./core/contract/surface.ts";
import type { OutboundReply } from "./core/domain/conversation.ts";
import type { RoundtablePlugin } from "./core/plugin-api/plugin.ts";
import { describeDb } from "./core/testing/database.ts";
import { type TestHost, testHost } from "./core/testing/test-host.ts";
import { AGENT_INBOX, AGENTS, type TurnRequest } from "./index.ts";

const hosts: TestHost[] = [];
afterEach(async () => {
	for (const host of hosts.splice(0)) await host.stop();
});

/** A runtime that answers each turn with its text, naming the conversation the turn ran in. */
const echo: AgentRuntime = {
	runTurn: async (request) => ({
		ok: true,
		text: `echo ${request.agent?.session ?? request.channel}: ${request.text}`,
	}),
	steer: async () => false,
	stop: () => false,
	startFresh: async () => undefined,
	deleteConversation: async () => undefined,
	pendingConfirmation: () => undefined,
	heldActions: async () => undefined,
	recentTranscript: async () => [],
};

const guide = {
	name: "guide",
	displayName: "Guide",
	prompt: "You guide the owner.",
	avatarPrompt: "A friendly guide",
};

/**
 * A chat surface `app` that hosts agent rooms, as pi-roundtable-web does: it records what it is
 * sent, and `say` delivers an owner's message to a room as the surface's own credential.
 */
function appSurface() {
	const replies: { channel: string; reply: OutboundReply }[] = [];
	let deliver: ((message: InboundMessage) => void) | undefined;
	const surface: ChatSurface = {
		surface: "app",
		agentRooms: true,
		start: async (delivery) => {
			deliver = delivery;
		},
		sendReply: async (channel, reply) => void replies.push({ channel, reply }),
	};
	const plugin: RoundtablePlugin = {
		name: "app",
		identities: [{ identity: "token:app-owner" }],
		setup: () => ({ surfaces: [surface] }),
	};
	const say = (channel: string, text: string, messageId = "m1") =>
		deliver?.({
			channel: channel as InboundMessage["channel"],
			messageId,
			actor: { provider: "token", subject: "app-owner", name: "Ada" },
			authorId: "app-owner",
			authorName: "Ada",
			authorIsBot: false,
			isDirect: false,
			mentionsBot: false,
			repliesToBot: false,
			text,
			attachments: [],
		});
	return { plugin, replies, say };
}

const until = async (done: () => boolean, what: string) => {
	const deadline = Date.now() + 10_000;
	while (!done()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(10);
	}
};

// Runs against a real PostgreSQL, only when ROUNDTABLE_TEST_DATABASE_URL is set.
describeDb("an agent team on a host without Discord", () => {
	test("boots with a room surface, names the first seed the coordinator, and answers a room message there", async () => {
		const app = appSurface();
		const host = await testHost({
			discord: false,
			runtime: echo,
			config: { agents: [guide] },
			plugins: [app.plugin],
		});
		hosts.push(host);
		const { team } = host.context.services.get(AGENTS);
		await until(() => team.coordinator() === "guide", "the seed agents");
		expect(team.coordinator()).toBe("guide");
		expect(team.guildId).toBe("local");
		expect(team.roomsOf("guide")).toEqual(["app:agent.guide"]);
		expect(team.owns("app:agent.guide")).toBe("agent");
		app.say("app:agent.guide", "hello");
		await until(() => app.replies.length > 0, "the agent's answer");
		const [answer] = app.replies;
		expect(answer?.channel).toBe("app:agent.guide");
		expect(answer?.reply.author).toEqual({ name: "Guide", agent: "guide" });
		// The turn ran in the room's own conversation, not in a Discord channel.
		expect(answer?.reply.chunks.join("")).toContain("echo app:agent.guide:");
		expect(answer?.reply.chunks.join("")).toContain("hello");
	});

	test("an inbox handoff can submit from its own room without spending an approval or waiting for itself", async () => {
		const app = appSurface();
		const requests: TurnRequest[] = [];
		const host = await testHost({
			discord: false,
			runtime: {
				...echo,
				runTurn: async (request) => {
					requests.push(request);
					return echo.runTurn(request);
				},
			},
			config: { agents: [guide] },
			plugins: [app.plugin],
		});
		hosts.push(host);
		const { services, queue } = host.context;
		const { team } = services.get(AGENTS);
		await until(() => team.coordinator() === "guide", "the seed agents");
		const inbox = services.get(AGENT_INBOX);
		const speaker = {
			id: "app-owner",
			principalId: "100000000000000001",
			name: "Ada",
			tier: "owner",
		} as const;
		const receipt = await queue.run("app:agent.guide", async () => {
			const accepted = await inbox.deliver("guide", {
				kind: "handoff",
				speaker,
				from: "Ada",
				text: "Yes",
				visible: "Request from Ada",
			});
			expect(requests).toHaveLength(0);
			return accepted;
		});
		if (receipt.status !== "accepted") throw new Error(receipt.message);
		expect(await receipt.outcome).toEqual({ status: "ran" });
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({
			channel: "app:agent.guide",
			speaker,
			provenance: "handoff",
			interactive: true,
		});
		expect(requests[0]?.confirmed).not.toBe(true);
		expect(requests[0]?.byMessage).not.toBe(true);
		expect(requests[0]?.messageSource).toBeUndefined();
		expect(app.replies[0]?.reply.chunks).toEqual(["Request from Ada"]);
		expect(app.replies[1]?.reply.chunks.join("")).toContain("From: Ada");
	});

	test("the configured coordinator is the one named, and its picture is the path the surface serves", async () => {
		const app = appSurface();
		const host = await testHost({
			discord: false,
			runtime: echo,
			config: {
				agents: [guide, { ...guide, name: "scribe", displayName: "Scribe" }],
				coordinator: "scribe",
			},
			plugins: [app.plugin],
		});
		hosts.push(host);
		const { team, avatars } = host.context.services.get(AGENTS);
		await until(() => team.coordinator() === "scribe", "the seed agents");
		expect(avatars.url(undefined)).toMatch(/^\/avatars\/[0-9a-f]{64}\.png$/);
	});

	test("fails at start, naming the missing surface, when nothing hosts the agents' rooms", async () => {
		await expect(
			testHost({
				discord: false,
				runtime: echo,
				config: { agents: [guide] },
			}),
		).rejects.toThrow(
			"agents need a surface that hosts their rooms, such as pi-roundtable-web",
		);
	});
});
