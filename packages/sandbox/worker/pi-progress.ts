const categories = new Map([
	["web_search", "search"],
	["fetch_content", "fetch"],
	["image_generate", "image"],
	["gif_search", "gif"],
	["youtube_search", "gif"],
	["read_attachment", "attachment"],
	["bash", "shell"],
	["read", "shell"],
	["edit", "shell"],
	["write", "shell"],
]);

type ToolEvent = { toolCallId: string; toolName: string } & (
	| { type: "tool_execution_start" }
	| { type: "tool_execution_end"; isError: boolean }
);

/** Keep raw ids local. Queue only serialized, allowlisted fields, never Pi events. */
export function workerProgress(turnId: string, unix: string) {
	const closed = new AbortController();
	const active = new Map<string, { call: number; category: string }>();
	let calls = 0;
	let seq = 0;
	let tail = Promise.resolve();
	function close() {
		closed.abort();
		active.clear();
	}
	async function post(body: string) {
		if (closed.signal.aborted) return;
		// Local broker socket only. A missing sequence disables progress for this turn.
		const response = await fetch("http://broker/worker/progress", {
			unix,
			method: "POST",
			body,
			signal: AbortSignal.any([closed.signal, AbortSignal.timeout(1000)]),
		});
		if (!response.ok) close();
		await response.body?.cancel();
	}
	function record(event: ToolEvent) {
		if (closed.signal.aborted) return;
		const key = event.toolCallId;
		const start = event.type === "tool_execution_start";
		if (start) {
			if (calls >= 128 || active.has(key)) return;
			active.set(key, {
				call: ++calls,
				category: categories.get(event.toolName) ?? "other",
			});
		}
		const call = active.get(key);
		if (!call) return;
		if (!start) active.delete(key);
		const body = JSON.stringify({
			turnId,
			seq: ++seq,
			...call,
			...(start ? { phase: "start" } : { phase: "end", ok: !event.isError }),
		});
		tail = tail.then(() => post(body)).catch(close);
	}
	return { record, close };
}
