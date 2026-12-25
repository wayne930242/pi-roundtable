import type { FrameTrial } from "../../../src/space/frame/trial.ts";
import { signal } from "../../lib/signal.ts";

/** Whether this browser holds a frame: asked once for all parts, and again by his press alone. */
export class Trial {
	readonly #changed = signal();
	readonly subscribe = this.#changed.subscribe;
	revision = 0;
	answer: FrameTrial | undefined;
	busy = false;
	tries = 0;
	constructor(private readonly ask: () => Promise<FrameTrial>) {}

	start(): void {
		if (!this.tries) void this.again();
	}
	async again(): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		this.tries += 1;
		this.#emit();
		this.answer = await this.ask();
		this.busy = false;
		this.#emit();
	}
	#emit(): void {
		this.revision += 1;
		this.#changed.emit();
	}
}
