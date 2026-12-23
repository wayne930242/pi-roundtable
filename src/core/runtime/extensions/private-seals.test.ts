import { expect, test } from "bun:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { markPrivateTool } from "../../domain/private-tools.ts";
import type { Speaker } from "../../identity/speakers.ts";
import { turnReaders } from "../session-conversation.ts";
import { MemoryDraws } from "./memory-draws.ts";
import { HIDDEN_MEMORY, memoryProjection } from "./private-memory.ts";
import { type PrivateTurn, sealPrivateCalls } from "./private-seals.ts";

markPrivateTool("diary_read");

const ANN: Speaker = {
	id: "ann-1",
	name: "Ann",
	tier: "member",
	principalId: "ann",
};

type Handler = (event: unknown) => unknown;

/** The sealing handlers of a session whose turn is Ann's. */
function handlers(draws = new MemoryDraws()) {
	const on = new Map<string, Handler>();
	const turn: PrivateTurn = {
		own: "ann",
		host: false,
		seal: { privateTo: "ann", sealed: true },
	};
	sealPrivateCalls(
		{
			on: (event: string, handler: Handler) => void on.set(event, handler),
		} as unknown as ExtensionAPI,
		() => turn,
		draws,
		() => "ann",
	);
	return (type: string, event: object) => on.get(type)?.(event);
}

const result = (toolName: string, details: unknown) => ({
	role: "toolResult" as const,
	toolCallId: toolName,
	toolName,
	content: [{ type: "text" as const, text: `${toolName} says` }],
	details: details as never,
	isError: false,
	timestamp: 1,
});

test("a speaker kept out of memory still reads what their own private calls found", () => {
	const readers = turnReaders(
		{ visibility: "shared" },
		() => ANN,
		() => true,
	);
	expect(readers.memory()).toBeUndefined();
	const view = { shared: true, reader: readers.memory(), ...readers.turn() };
	const shown = JSON.stringify(
		memoryProjection(
			[
				result("diary_read", { privateTo: "ann", sealed: true }),
				result("memory_search", { privateTo: "ann" }),
			],
			view,
		),
	);
	expect(shown).toContain("diary_read says");
	expect(shown).not.toContain("memory_search says");
	expect(shown).toContain(HIDDEN_MEMORY);
});

test("a private conversation is its person's in every turn; the host's own turns say they are", () => {
	const system = { ...ANN, principalId: "system" };
	const mine = turnReaders(
		{ visibility: "private", principalId: "bo" },
		() => system,
		() => false,
	);
	expect(mine.person).toBe("bo");
	expect(mine.turn()).toMatchObject({ own: "bo", host: true });
	const shared = turnReaders(
		{ visibility: "shared" },
		() => system,
		() => false,
	);
	expect(shared.person).toBeUndefined();
	expect(shared.turn()).toMatchObject({ own: undefined, host: true });
});

test("a result another extension stripped of whose it is reaches no one", () => {
	const emit = handlers();
	emit("tool_execution_start", { toolCallId: "c" });
	expect(
		emit("tool_result", {
			toolCallId: "c",
			toolName: "diary_read",
			details: 1,
		}),
	).toEqual({ details: { sealed: true } });
});

test("a call that drew on two people's data reaches neither", () => {
	const draws = new MemoryDraws();
	const emit = handlers(draws);
	emit("tool_execution_start", { toolCallId: "outer" });
	emit("tool_execution_start", {
		toolCallId: "outer/1",
		parentToolCallId: "outer",
	});
	emit("tool_execution_end", {
		toolCallId: "outer/1",
		toolName: "diary_read",
		parentToolCallId: "outer",
		result: { details: { privateTo: "bo", sealed: true } },
	});
	draws.drawn(["outer"]);
	expect(
		emit("tool_result", {
			toolCallId: "outer",
			toolName: "run_script",
			details: { lines: 2 },
		}),
	).toEqual({ details: { lines: 2, sealed: true } });
});

test("a call beside a private one keeps its own result as it was", () => {
	const emit = handlers();
	emit("tool_execution_start", { toolCallId: "a" });
	emit("tool_execution_start", { toolCallId: "b" });
	emit("tool_execution_end", {
		toolCallId: "a",
		toolName: "diary_read",
		result: { details: { privateTo: "ann", sealed: true } },
	});
	expect(
		emit("tool_result", { toolCallId: "b", toolName: "calendar", details: {} }),
	).toBeUndefined();
	expect(
		emit("message_end", { message: result("calendar", {}) }),
	).toBeUndefined();
});
