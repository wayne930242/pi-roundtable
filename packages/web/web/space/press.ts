import type {
	ScheduleAct,
	SpacePress,
	SpacePressed,
} from "../../src/api-types.ts";
import type { Id } from "../../src/space/types.ts";
import { store } from "../lib/app-store.ts";
import type { PocketServer } from "../lib/pocket-server.ts";
import { listedCoordinator } from "../lib/primary-chat.ts";
import type { RoomsState } from "../lib/rooms.ts";
import { navigate } from "../lib/router.ts";
import { openedConnection } from "../lib/socket.ts";
import { type Lost, newId, type Refused, refusalOf } from "./writes.ts";

/** What became of the last press of an element, for as long as its part has to say so. */
export type PressState = { act?: ScheduleAct | undefined } & (
	| { is: "busy" }
	| Refused
	| Lost
);

/** What the presses need of their Space. */
interface Pressed {
	readonly id: Id;
	/** The version he sees; none before the first answer. */
	version(): number | undefined;
	/** Reads the Space again: it tells how what was pressed goes on. */
	load(): Promise<void>;
	changed(): void;
	readonly ended: AbortSignal;
}

/** A second tap of the same finger. */
const TAP_MS = 1000;

/**
 * The presses the server carries out. Each names its element and nothing of what it does, and an
 * element has one press at a time: until its answer is here, a further one is not sent.
 */
export class Presses {
	readonly #asks = new Map<Id, SpacePress>();
	readonly #states = new Map<Id, PressState>();
	constructor(
		private readonly space: Pressed,
		private readonly server: PocketServer,
	) {}

	of(el: Id): PressState | undefined {
		return this.#states.get(el);
	}

	async press(el: Id, act?: ScheduleAct): Promise<void> {
		const version = this.space.version();
		const before = this.#states.get(el)?.is;
		// Of a press nobody knows the end of, only the very same is asked again.
		if (version === undefined || before === "busy" || before === "lost") return;
		await this.#send({ requestId: newId(), version, el, ...(act && { act }) });
	}
	/** The same press once more, under its own id: whatever became of the first, it is done once. */
	async again(el: Id): Promise<void> {
		const ask = this.#asks.get(el);
		if (ask && this.#states.get(el)?.is === "lost") await this.#send(ask);
	}
	/** He lets it be. What the Space tells next shows what became of it. */
	letBe(el: Id): void {
		this.#states.delete(el);
		this.space.changed();
		void this.space.load();
	}

	async #send(ask: SpacePress): Promise<void> {
		const { el, act } = ask;
		this.#asks.set(el, ask);
		this.#states.set(el, { is: "busy", act });
		this.space.changed();
		let end: Refused | Lost | undefined;
		try {
			await this.server.ask<SpacePressed>(`spaces/${this.space.id}/press`, {
				method: "POST",
				body: ask,
			});
		} catch (failure) {
			end = refusalOf(failure);
		}
		if (this.space.ended.aborted) return;
		// Its part stays as it is until the Space tells more, so that nothing can be pressed in between.
		if (end?.is !== "lost") await this.space.load();
		if (end) this.#states.set(el, { ...end, act });
		else this.#states.delete(el);
		this.space.changed();
	}
}

/** The coordinator's room, where a question of a page goes; none that takes no message. */
export function coordinatorRoom(state: RoomsState): string | undefined {
	const key = listedCoordinator(state);
	return key && !state.rooms[key]?.view?.readOnly ? key : undefined;
}

let asked = 0;
/**
 * Says his words in the coordinator's room, as if he had written them there, and goes there. One
 * that was not taken stands in that room as any message of his does that was not sent.
 */
export function ask(text: string): void {
	const room = coordinatorRoom(store.getState());
	const connection = openedConnection();
	if (!room || !connection || Date.now() - asked < TAP_MS) return;
	asked = Date.now();
	connection.say(room, text);
	navigate("room", room);
}
