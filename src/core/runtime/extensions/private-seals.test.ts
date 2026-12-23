import { expect, test } from "bun:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	joinedSeal,
	markPrivateTool,
	type PrivateSeal,
} from "../../domain/private-tools.ts";
import type { Speaker } from "../../identity/speakers.ts";
import { turnReaders } from "../session-conversation.ts";
import { confirmedTurnText } from "./held-calls.ts";
import { heldCall } from "./hold-lookups.ts";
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

test("a call that forwards a result for the host's turns is the host's only while all it holds is", () => {
	const forwarded: PrivateSeal = { privateTo: "bo", host: true, sealed: true };
	const outer = (inner: object | undefined, drew: boolean) => {
		const draws = new MemoryDraws();
		const emit = handlers(draws);
		emit("tool_execution_start", { toolCallId: "outer" });
		if (inner)
			emit("tool_execution_end", {
				toolCallId: "outer/1",
				toolName: "diary_read",
				parentToolCallId: "outer",
				result: { details: inner },
			});
		if (drew) draws.drawn(["outer"]);
		return emit("tool_result", {
			toolCallId: "outer",
			toolName: "run_script",
			details: forwarded,
		});
	};
	// Another person's private call, and Ann's memory, are not the host's to read.
	expect(outer({ privateTo: "ann", sealed: true }, false)).toEqual({
		details: { sealed: true },
	});
	expect(outer(undefined, true)).toEqual({ details: { sealed: true } });
	expect(outer(forwarded, false)).toEqual({ details: forwarded });
	// What is the host's for its one owner alone makes the whole so, and two such owners leave none.
	const lent = { ...forwarded, soleOwner: "bo" };
	expect(outer(lent, false)).toEqual({ details: lent });
	const others = { ...forwarded, soleOwner: "cy" };
	const both = memoryProjection(
		[
			result("diary_read", lent),
			result("run_script", joinedSeal(lent, others)),
		],
		{ shared: true, reader: undefined, host: true, soleOwner: "bo" },
	);
	expect(JSON.stringify(both)).toContain("diary_read says");
	expect(JSON.stringify(both)).not.toContain("run_script says");
});

test("an unanswered call stays hidden when a later call's result has its id", () => {
	const called = (name: string, more: object) => ({
		role: "assistant" as const,
		content: [
			{
				type: "toolCall" as const,
				id: "call_0",
				name,
				arguments: { note: `${name} asks` },
				...more,
			},
		],
	});
	const history = [
		called("diary_gone", { seal: { privateTo: "ann", sealed: true } }),
		{ role: "user", content: "Hello.", timestamp: 1 },
		called("calendar", {}),
		{ ...result("calendar", {}), toolCallId: "call_0" },
	] as unknown as Parameters<typeof memoryProjection>[0];
	const shownTo = (reader: string) =>
		JSON.stringify(
			memoryProjection(history, { shared: true, reader }) ?? history,
		);
	expect(shownTo("bo")).not.toContain("diary_gone asks");
	expect(shownTo("ann")).toContain("diary_gone asks");
});

test("a held private call approved after its plugin is gone is not repeated to the room", () => {
	const text = (tool: string) => {
		const held = heldCall(
			tool,
			{ note: "SECRET" },
			{ action: "read" },
			"owner",
		);
		// As the host reloads it after a restart without the plugin.
		const stored = JSON.stringify(held).replace("diary_read", "diary_gone");
		return confirmedTurnText(
			{ selectionId: "s", heldAt: new Date(), calls: [JSON.parse(stored)] },
			"Yes.",
			{ name: "Riley" } as Parameters<typeof confirmedTurnText>[2],
		);
	};
	expect(text("diary_read")).toContain("diary_gone");
	expect(text("diary_read")).not.toContain("SECRET");
	expect(text("calendar")).toContain("SECRET");
});
