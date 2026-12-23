import { describe, expect, test } from "bun:test";
import type { SessionConversation } from "../domain/sessions.ts";
import {
	lastReply,
	thinkingOf,
	transcriptOf,
	turnAnswer,
} from "./turn-answer.ts";

const assistant = (
	text: string,
	stopReason = "stop",
	thinking?: { thinking: string; redacted?: boolean },
) => ({
	role: "assistant",
	stopReason,
	content: [
		...(thinking ? [{ type: "thinking", ...thinking }] : []),
		{ type: "text", text },
	],
});
const user = { role: "user", content: "hi" };

describe("turnAnswer", () => {
	test("answers with the last message's text and its visible thinking", () => {
		expect(
			turnAnswer(
				[
					user,
					assistant("tool call", "toolUse", { thinking: " plan " }),
					assistant(" done ", "stop", { thinking: "secret", redacted: true }),
				],
				false,
				true,
			),
		).toEqual({ ok: true, text: "done", thinking: "plan" });
	});

	test("gives its thinking only where all who read it may read what the turn held", () => {
		// A worker's report, or the outer call of a nested one, records whose memory it holds.
		const report = {
			role: "toolResult",
			toolCallId: "1",
			toolName: "ask_worker",
			details: { privateTo: "ann" },
		};
		const thinkingIn = (where?: SessionConversation) => {
			const answer = turnAnswer(
				[user, report, assistant("done", "stop", { thinking: "plan" })],
				false,
				true,
				where,
			);
			return answer.ok ? answer.thinking : answer.error;
		};
		const privateTo = (principalId: string) =>
			thinkingIn({ visibility: "private", principalId });
		expect(privateTo("ann")).toBe("plan");
		expect(privateTo("bo")).toBeUndefined();
		expect(thinkingIn({ visibility: "shared" })).toBeUndefined();
		// Unknown who reads it.
		expect(thinkingIn()).toBeUndefined();
	});

	test("keeps every final answer of a steered run", () => {
		expect(
			turnAnswer(
				[
					assistant("first"),
					user,
					assistant("tool", "toolUse"),
					assistant("second"),
				],
				true,
				true,
			),
		).toEqual({ ok: true, text: "first\n\nsecond" });
	});

	test("fails without a usable answer", () => {
		const none = turnAnswer([user], false, true);
		expect(none.ok || none.error.message).toBe(
			"the run produced no assistant message",
		);
		const blank = turnAnswer([assistant("  ")], false, true);
		expect(blank.ok || blank.error.message).toBe(
			"the final assistant message has no text",
		);
	});

	test("an unattended turn with nothing to say answers with empty text", () => {
		expect(turnAnswer([user, assistant("  ")], false, false)).toEqual({
			ok: true,
			text: "",
		});
		expect(
			turnAnswer([assistant("tool", "toolUse"), assistant("")], true, false),
		).toEqual({ ok: true, text: "" });
	});

	test("an unattended turn still fails without an assistant message", () => {
		const none = turnAnswer([user], false, false);
		expect(none.ok || none.error.message).toBe(
			"the run produced no assistant message",
		);
	});
});

describe("session helpers", () => {
	test("full replies opt out of transcript clipping for assistant text only", () => {
		const prefix = "a".repeat(1000);
		const text = [prefix, "", "```suggest", "- More", "```"].join("\n");
		const messages = [user, { ...user, content: text }, assistant(text)];
		expect(transcriptOf(messages, 2)).toEqual([
			{ role: "user", text: prefix },
			{ role: "assistant", text: prefix },
		]);
		expect(transcriptOf(messages, 2, { fullReplies: true })).toEqual([
			{ role: "user", text: prefix },
			{ role: "assistant", text },
		]);
	});

	test("lastReply is the last answer's text, or undefined", () => {
		expect(lastReply([assistant("a"), user, assistant(" b ")])).toBe("b");
		expect(lastReply([user])).toBeUndefined();
	});

	test("thinkingOf skips redacted thinking", () => {
		expect(
			thinkingOf([
				assistant("x", "stop", { thinking: "one" }),
				assistant("y", "stop", { thinking: "two", redacted: true }),
			]),
		).toBe("one");
	});
});
