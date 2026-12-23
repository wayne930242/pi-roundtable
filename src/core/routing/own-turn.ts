import type { OutboundReply } from "../domain/conversation.ts";
import type { TurnCause, TurnEnding, TurnHandle } from "../domain/turn.ts";
import type { Logger } from "../kernel/log.ts";

type Listener = Parameters<TurnHandle["onEnd"]>[0];

/** A turn as the pipeline that runs it keeps it: the handle its tools get, and how it ends. */
export class OwnTurn {
	readonly handle: TurnHandle;
	readonly #logger: Pick<Logger, "warn">;
	#listeners: Listener[] = [];
	/** Whether its answer went to the surface. */
	#answered = false;
	/** The last message the surface said the answer became. */
	#last: string | undefined;
	#ending: TurnEnding | undefined;

	constructor(cause: TurnCause | undefined, logger: Pick<Logger, "warn">) {
		this.#logger = logger;
		this.handle = {
			...(cause ? { cause } : {}),
			onEnd: (listener) => {
				if (this.#ending) void this.#tell(listener, this.#ending);
				else this.#listeners.push(listener);
			},
		};
	}

	/**
	 * Posts the turn's answer. `send` gives the surface what it is handed, by which the surface says
	 * which messages the answer became; nothing when no tool waits for the end.
	 */
	async answer(
		send: (told: Pick<OutboundReply, "posted">) => Promise<void>,
	): Promise<void> {
		await send(
			this.#listeners.length === 0
				? {}
				: {
						posted: (messageId) => {
							this.#last = messageId;
						},
					},
		);
		this.#answered = true;
	}

	/** Tells the turn's listeners how it ended, and waits for them; never rejects. */
	async end(): Promise<void> {
		const reply = this.#last ?? (this.#answered ? undefined : null);
		const ending: TurnEnding = reply === undefined ? {} : { reply };
		this.#ending = ending;
		await Promise.all(
			this.#listeners.splice(0).map((listener) => this.#tell(listener, ending)),
		);
	}

	async #tell(listener: Listener, ending: TurnEnding): Promise<void> {
		try {
			await listener(ending);
		} catch (error) {
			this.#logger.warn({ err: error }, "a listener of a turn's end failed");
		}
	}
}
