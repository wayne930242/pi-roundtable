import type { StateStore } from "@json-render/core";
import { shownOf } from "../../src/space/filter.ts";
import type { SpaceDef, SpaceState } from "../../src/space/types.ts";
import { signal } from "../lib/signal.ts";

const NOTHING: SpaceState = {
	data: {},
	me: { owner: false },
	ui: {},
	shown: {},
};
const UI = /^\/ui\/([a-z][a-z0-9_]*)$/;

/**
 * The state a Space's pages are drawn from. The renderer may write to any path of a store; this one
 * takes writes to `/ui/<name>` alone, and the server's answers come in by a way of their own.
 */
export class PageStore implements StateStore {
	readonly #changed = signal();
	readonly subscribe = this.#changed.subscribe;
	#def: SpaceDef | undefined;
	#state = NOTHING;

	getSnapshot = () => this.#state as unknown as Record<string, unknown>;
	/** What he typed or chose on the pages. */
	get ui(): SpaceState["ui"] {
		return this.#state.ui;
	}

	get = (path: string): unknown =>
		path
			.split("/")
			.slice(1)
			.reduce<unknown>(
				(at, key) =>
					typeof at === "object" && at !== null && Object.hasOwn(at, key)
						? (at as Record<string, unknown>)[key]
						: undefined,
				this.#state,
			);

	set = (path: string, value: unknown): void => this.update({ [path]: value });

	update = (updates: Record<string, unknown>): void => {
		const ui = { ...this.#state.ui };
		for (const [path, value] of Object.entries(updates)) {
			const name = UI.exec(path)?.[1];
			if (!name) continue;
			if (value === undefined) delete ui[name];
			else if (["string", "number", "boolean"].includes(typeof value))
				ui[name] = value as string | number | boolean;
		}
		const names = new Set([...Object.keys(ui), ...Object.keys(this.#state.ui)]);
		if ([...names].some((name) => ui[name] !== this.#state.ui[name]))
			this.#put({ ...this.#state, ui });
	};

	/** What the server answered. */
	take(def: SpaceDef, data: SpaceState["data"], owner: boolean): void {
		this.#def = def;
		this.#put({ ...this.#state, data, me: { owner } });
	}

	#put(state: SpaceState): void {
		this.#state = {
			...state,
			shown: this.#def ? shownOf(this.#def, state) : {},
		};
		this.#changed.emit();
	}
}
