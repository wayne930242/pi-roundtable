import { describe, expect, test } from "bun:test";
import type { TurnProgress } from "../domain/progress.ts";
import { LEDGER_TOOLS } from "../domain/task-tool-names.ts";
import {
	PROGRESS_PREVIEW_CHARS,
	progressReporter,
	toolPreview,
} from "./turn-progress.ts";

/** A reporter over a clock the test moves, recording what it sends. */
function reporter() {
	const sent: TurnProgress[] = [];
	const timers: { run: () => void; at: number }[] = [];
	let now = 0;
	const progress = progressReporter((event) => void sent.push(event), {
		intervalMs: 250,
		setTimer: (run, ms) => {
			const timer = { run, at: now + ms };
			timers.push(timer);
			return () => {
				timers.splice(timers.indexOf(timer), 1);
			};
		},
	});
	return {
		sent,
		progress,
		advance(ms: number) {
			now += ms;
			for (const timer of [...timers])
				if (timer.at <= now) {
					timers.splice(timers.indexOf(timer), 1);
					timer.run();
				}
		},
		pending: () => timers.length,
	};
}

describe("a tool the gate refused", () => {
	function refusing(refusals: Record<string, "declined" | "expired">) {
		const sent: TurnProgress[] = [];
		const progress = progressReporter((event) => void sent.push(event), {
			refusalOf: (id) => refusals[id],
		});
		return { sent, progress };
	}

	test("ends with the reason it was refused, for a failed result only", () => {
		const { sent, progress } = refusing({ a: "declined", b: "expired" });
		progress.toolEnd("a", "mail", true);
		progress.toolEnd("b", "mail", true);
		progress.toolEnd("c", "mail", true);
		progress.toolEnd("a", "mail", false);
		expect(sent).toEqual([
			{
				type: "tool_end",
				id: "a",
				tool: "mail",
				ok: false,
				refused: "declined",
			},
			{
				type: "tool_end",
				id: "b",
				tool: "mail",
				ok: false,
				refused: "expired",
			},
			{ type: "tool_end", id: "c", tool: "mail", ok: false },
			{ type: "tool_end", id: "a", tool: "mail", ok: true },
		]);
	});

	test("is read from the session's own end event", () => {
		const { sent, progress } = refusing({ x: "declined" });
		progress.observe({
			type: "tool_execution_end",
			toolCallId: "x",
			toolName: "mail",
			result: {},
			isError: true,
		});
		expect(sent).toEqual([
			{
				type: "tool_end",
				id: "x",
				tool: "mail",
				ok: false,
				refused: "declined",
			},
		]);
	});
});

describe("progressReporter", () => {
	test("no ledger call previews its arguments, even before a refusal or interruption", () => {
		const leaked: string[] = [];
		for (const tool of LEDGER_TOOLS) {
			const { sent, progress } = reporter();
			for (const id of ["ok", "refused", "interrupted"]) {
				progress.observe({
					type: "tool_execution_start",
					toolCallId: id,
					toolName: tool,
					args: { title: `PRIVATE_ARG_${id}\n\u96ea`, text: "x".repeat(500) },
				});
				if (id !== "interrupted")
					progress.observe({
						type: "tool_execution_end",
						toolCallId: id,
						toolName: tool,
						result: { content: "PRIVATE_RESULT" },
						isError: id === "refused",
					});
			}
			progress.close();
			if (JSON.stringify(sent).includes("PRIVATE_")) leaked.push(tool);
			expect(sent.filter((e) => e.type === "tool_start")).toHaveLength(3);
			expect(sent.filter((e) => e.type === "tool_end")).toEqual([
				{ type: "tool_end", id: "ok", tool, ok: true },
				{ type: "tool_end", id: "refused", tool, ok: false },
			]);
		}
		expect(leaked).toEqual([]);
	});

	test("text deltas are joined and sent at most once per interval", () => {
		const { sent, progress, advance } = reporter();
		progress.text("Hel");
		progress.text("lo");
		expect(sent).toEqual([]);
		advance(250);
		expect(sent).toEqual([{ type: "text", delta: "Hello" }]);
		progress.text(", world");
		advance(100);
		expect(sent).toHaveLength(1);
		advance(150);
		expect(sent.at(-1)).toEqual({ type: "text", delta: ", world" });
	});

	test("the text so far is sent before a tool starts or ends, so the order holds", () => {
		const { sent, progress, pending } = reporter();
		progress.text("Let me look.");
		progress.toolStart("call-1", "probe", { query: "inn" });
		progress.text("Found");
		progress.toolEnd("call-1", "probe", false);
		expect(sent).toEqual([
			{ type: "text", delta: "Let me look." },
			{
				type: "tool_start",
				id: "call-1",
				tool: "probe",
				preview: '{"query":"inn"}',
			},
			{ type: "text", delta: "Found" },
			{ type: "tool_end", id: "call-1", tool: "probe", ok: true },
		]);
		expect(pending()).toBe(0);
	});

	test("a failed tool ends with ok false", () => {
		const { sent, progress } = reporter();
		progress.toolEnd("call-2", "bash", true);
		expect(sent).toEqual([
			{ type: "tool_end", id: "call-2", tool: "bash", ok: false },
		]);
	});

	test("close sends what is left and nothing after it", () => {
		const { sent, progress, advance, pending } = reporter();
		progress.text("last words");
		progress.close();
		expect(sent).toEqual([{ type: "text", delta: "last words" }]);
		expect(pending()).toBe(0);
		progress.text("too late");
		progress.toolStart("call-3", "probe", {});
		advance(1000);
		expect(sent).toHaveLength(1);
	});

	test("a sink that throws loses that event and never the turn", () => {
		const seen: TurnProgress[] = [];
		const progress = progressReporter(
			(event) => {
				seen.push(event);
				throw new Error("surface gone");
			},
			{ intervalMs: 250, setTimer: () => () => undefined },
		);
		expect(() => progress.toolStart("call-4", "probe", {})).not.toThrow();
		expect(() => progress.close()).not.toThrow();
		expect(seen).toHaveLength(1);
	});
});

describe("toolPreview", () => {
	test("is one line of the arguments, cut to the preview length", () => {
		expect(toolPreview({ path: "a.md" })).toBe('{"path":"a.md"}');
		expect(toolPreview({ text: "one\ntwo" })).toBe('{"text":"one\\ntwo"}');
		const long = toolPreview({ text: "x".repeat(500) });
		expect(long).toHaveLength(PROGRESS_PREVIEW_CHARS);
		expect(long?.endsWith("…")).toBe(true);
	});

	test("is absent for no arguments or ones that cannot be written", () => {
		expect(toolPreview(undefined)).toBeUndefined();
		expect(toolPreview({})).toBeUndefined();
		const cyclic: Record<string, unknown> = {};
		cyclic.self = cyclic;
		expect(toolPreview(cyclic)).toBeUndefined();
	});
});
