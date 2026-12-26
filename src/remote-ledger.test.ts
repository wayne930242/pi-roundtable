import { expect, test } from "bun:test";
import { defaultConversation } from "../packages/mcp/src/remote-mcp/default-conversation.ts";
import {
	allowsTaskTools,
	BOOK_TOOL_GROUP,
	ENTRY_TOOL_GROUP,
} from "./core/agents/task-tool-scope.ts";
import type { SessionContext } from "./core/domain/sessions.ts";
import { ledgerTools } from "./core/modules/task-ledger/session-tools.ts";
import type { AgentServer, TaskLedger } from "./index.ts";
import { channelQueue } from "./kit/index.ts";
import { OWNER_SPEAKER } from "./testing.ts";

test("even an owner's remote MCP turn cannot start an owner task, directly or by inbox", async () => {
	const server = {
		directory: {
			agent: (name: string) => ({ name, status: "active" }),
			placeOwner: () => ({ kind: "agent", name: "guide" }),
		},
		team: { coordinator: () => "guide" },
		runtime: { heldActions: async () => undefined },
	} as unknown as AgentServer;
	const { sessionTools } = ledgerTools({} as TaskLedger, server);
	const home = "desk:guide";
	const direct = {
		kind: "agent",
		agent: { name: "guide", home, session: home },
		turnChannel: home,
		homeChannel: home,
	} as unknown as SessionContext;
	const offered = (session: SessionContext) =>
		sessionTools
			.filter((t) => t.snapshot().factory(session))
			.map((t) => t.name);
	expect(offered(direct)).toContain("tool:task_create");
	const remote = defaultConversation({
		queue: channelQueue(),
		server: () => server,
		toolTiers: { minTier: () => "owner", allows: (tier) => tier === "owner" },
		turns: {
			run: async ({ kind, speaker }) => {
				expect(kind).toBe("remote");
				expect(speaker?.tier).toBe("owner");
				// Even a remote profile given the coordinator's room lacks an agent session.
				expect(offered({ ...direct, kind, speaker: () => speaker })).toEqual(
					[],
				);
				for (const group of [BOOK_TOOL_GROUP, ENTRY_TOOL_GROUP] as const)
					expect(allowsTaskTools(group, speaker, true, "handoff")).toBe(false);
				return { ok: true, text: "checked" };
			},
		},
	});
	expect(await remote.answer("mcp:one", "Start a task", OWNER_SPEAKER)).toEqual(
		{ ok: true, text: "checked" },
	);
});
