import type { TurnProgress } from "pi-roundtable";
import { boundedText, isRecord } from "./protocol.ts";

const tools = new Map([
	["search", "web_search"],
	["fetch", "fetch_content"],
	["image", "image_generate"],
	["gif", "gif_search"],
	["attachment", "read_attachment"],
	["shell", "bash"],
	["other", "unknown"],
]);

/** One delivered turn only. This lane spends none of the model/tool budget. */
export class PiProgress {
	readonly #closed = new AbortController();
	readonly #active = new Map<number, string>();
	readonly #prefix = crypto.randomUUID();
	#seq = 0;
	#calls = 0;
	#remaining = 256;
	#reading = false;
	constructor(
		private readonly send: (event: TurnProgress) => void,
		binding: AbortSignal,
	) {
		if (binding.aborted) this.close();
		else
			binding.addEventListener("abort", () => this.close(), {
				once: true,
				signal: this.#closed.signal,
			});
	}

	#emit(event: TurnProgress) {
		try {
			void Promise.resolve(this.send(event)).catch(() => {});
		} catch {
			// A surface failure must never reach the worker or affect the result.
		}
	}

	close() {
		if (this.#closed.signal.aborted) return;
		this.#closed.abort();
		for (const [call, tool] of this.#active)
			this.#emit({
				type: "tool_end",
				id: `${this.#prefix}:${call}`,
				tool,
				ok: false,
			});
		this.#active.clear();
	}

	async receive(request: Request, turnId: string): Promise<Response> {
		if (this.#reading || this.#remaining <= 0)
			return new Response(null, { status: 429 });
		this.#remaining--;
		this.#reading = true;
		try {
			const signal = AbortSignal.any([
				this.#closed.signal,
				request.signal,
				AbortSignal.timeout(1000),
			]);
			const value: unknown = JSON.parse(
				await boundedText(request.body, 2048, signal),
			);
			signal.throwIfAborted();
			if (isRecord(value) && value.turnId === turnId && this.#accept(value))
				return new Response(null, { status: 204 });
		} catch {
			// Invalid or expired telemetry is discarded without logging its contents.
		} finally {
			this.#reading = false;
		}
		return new Response(null, { status: 400 });
	}

	#accept(value: Record<string, unknown>): boolean {
		const { seq, call, phase, category, ok } = value;
		const tool = typeof category === "string" && tools.get(category);
		if (
			!tool ||
			seq !== this.#seq + 1 ||
			typeof call !== "number" ||
			!Number.isInteger(call)
		)
			return false;
		const id = `${this.#prefix}:${call}`;
		const fields = Object.keys(value).length;
		if (
			phase === "start" &&
			fields === 5 &&
			call === this.#calls + 1 &&
			call <= 128
		) {
			this.#calls = call;
			this.#active.set(call, tool);
			this.#seq++;
			this.#emit({ type: "tool_start", id, tool });
		} else if (
			phase === "end" &&
			fields === 6 &&
			typeof ok === "boolean" &&
			this.#active.get(call) === tool
		) {
			this.#active.delete(call);
			this.#seq++;
			this.#emit({ type: "tool_end", id, tool, ok });
		} else return false;
		return true;
	}
}
