import {
	COMPLETIONS,
	type Completions,
	definePlugin,
	type RoundtablePlugin,
} from "pi-roundtable";
import { until } from "./app-fixture.ts";

type Request = Parameters<Completions["complete"]>[0];

/** One call the host made, answered when the test says. */
export interface ModelCall extends Request {
	answer(text: string): void;
	fail(error: Error): void;
}

/** A model that waits for the test: each call is kept as it came, and ends when answered or aborted. */
export class FakeModel {
	readonly calls: ModelCall[] = [];
	#taken = 0;

	readonly plugin: RoundtablePlugin = definePlugin({
		name: "fake-completions",
		provides: [COMPLETIONS],
		replaces: [COMPLETIONS],
		setup: ({ services }) => {
			services.provide(COMPLETIONS, {
				complete: (request: Request) => {
					const { promise, resolve, reject } = Promise.withResolvers<string>();
					request.signal.addEventListener("abort", () =>
						reject(request.signal.reason),
					);
					this.calls.push({ ...request, answer: resolve, fail: reject });
					return promise;
				},
			});
			return {};
		},
	});

	/** The next call that no test has taken yet. */
	next(ms?: number): Promise<ModelCall> {
		return until(async () => {
			const call = this.calls[this.#taken];
			if (call) this.#taken++;
			return call;
		}, ms);
	}

	/** Whether no further call comes within `ms`. */
	async quiet(ms = 150): Promise<boolean> {
		await Bun.sleep(ms);
		return this.calls.length === this.#taken;
	}
}
