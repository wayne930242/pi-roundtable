import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { TurnProgress } from "../domain/progress.ts";
import type { RunningTurn } from "./running-turn.ts";

type Parent = Pick<RunningTurn, "progress">;

/** A worker owns its call ids. Neither Pi's ids nor its tool payloads cross into the parent. */
export function taskProgress(parent: Parent, active: () => Parent | undefined) {
	const open = new Map<string, { id: string; tool: string }>();
	let closed = false;
	function send(event: TurnProgress) {
		if (active() !== parent || !parent.progress) return;
		const sink = parent.progress;
		try {
			void Promise.resolve(sink(event)).catch(() => undefined);
		} catch {
			// A failed surface must not fail the worker.
		}
	}
	function end(raw: string, ok: boolean) {
		const call = open.get(raw);
		if (!call) return;
		open.delete(raw);
		send({ type: "tool_end", ...call, ok });
	}
	return {
		observe(event: AgentSessionEvent) {
			if (closed || active() !== parent || !parent.progress) return;
			if (event.type === "tool_execution_start") {
				if (open.has(event.toolCallId)) return;
				const call = {
					id: `task:${crypto.randomUUID()}`,
					tool: event.toolName,
				};
				open.set(event.toolCallId, call);
				send({ type: "tool_start", ...call });
			} else if (event.type === "tool_execution_end") {
				end(event.toolCallId, !event.isError);
			}
		},
		close() {
			closed = true;
			for (const raw of open.keys()) end(raw, false);
		},
	};
}
