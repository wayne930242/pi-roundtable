import type { OutboundReply, TurnResult } from "../domain/conversation.ts";
import type { TurnCause, TurnEnding, TurnHandle } from "../domain/turn.ts";
import type { Logger } from "../kernel/log.ts";
import { isQuiet } from "../presentation/reply-body.ts";
import { withQuestionSource } from "./question-origin.ts";
import { currentRecord } from "./turn-records.ts";

type Listener = Parameters<TurnHandle["onEnd"]>[0];

/** How long the conversation's next turn waits for one listener. */
const LISTENER_MS = 3_000;

/** A turn as the pipeline that runs it keeps it: the handle its tools get, and how it ends. */
export class OwnTurn {
	readonly handle: TurnHandle;
	readonly #logger: Pick<Logger, "warn">;
	#listeners: Listener[] = [];
	/** Whether it gave an answer, on the surface or elsewhere. */
	#answered = false;
	/** The last message the surface said the answer became. */
	#last: string | undefined;
	#ending: TurnEnding | undefined;

	/** `task`: the task whose conversation it runs in. Only there is it kept under an id. */
	constructor(
		{ cause, turnId }: { cause?: TurnCause; turnId?: string },
		logger: Pick<Logger, "warn">,
		task?: object,
	) {
		this.#logger = logger;
		const record = currentRecord();
		this.handle = {
			// A steer can add button text after the turn began. Keep the approval rules separate.
			get generated() {
				return record?.messages.some(
					(m) => m.generated || m.authorIsBot || m.integration,
				)
					? (true as const)
					: undefined;
			},
			...(cause ? { cause } : {}),
			...(task && turnId ? { turnId } : {}),
			onEnd: (listener) => {
				if (this.#ending) void this.#tell(listener, this.#ending);
				else this.#listeners.push(listener);
			},
		};
	}

	run<T>(
		source: Parameters<typeof withQuestionSource>[0],
		run: () => Promise<T>,
	) {
		return withQuestionSource(source, this.handle, run);
	}

	/**
	 * Posts the turn's answer. `send` gives the surface what it is handed, by which the surface says
	 * which messages the answer became; nothing when no tool waits for the end. It answers whether
	 * anything was posted: a place archived while the turn ran gets nothing.
	 */
	async answer(
		send: (told: Pick<OutboundReply, "posted">) => Promise<boolean>,
	): Promise<void> {
		this.#answered = await send(
			this.#listeners.length === 0
				? {}
				: {
						posted: (messageId) => {
							this.#last = messageId;
						},
					},
		);
	}

	/** Leaves the answer to the turn's caller, as a task's is. What it becomes there is not known here. */
	handOver(result: TurnResult): TurnResult {
		this.#answered = !isQuiet(result);
		return result;
	}

	/** Tells the turn's listeners how it ended, and waits a few seconds for each; never rejects. */
	async end(): Promise<void> {
		const reply = this.#last ?? (this.#answered ? undefined : null);
		const ending: TurnEnding = reply === undefined ? {} : { reply };
		this.#ending = ending;
		await Promise.all(
			this.#listeners.splice(0).map((listener) => this.#tell(listener, ending)),
		);
	}

	/** Resolves when the listener is done or its time is up. One that fails after that is still logged. */
	#tell(listener: Listener, ending: TurnEnding): Promise<void> {
		const told = (async () => {
			try {
				await listener(ending);
			} catch (error) {
				this.#logger.warn({ err: error }, "a listener of a turn's end failed");
			}
		})();
		const { promise, resolve } = Promise.withResolvers<void>();
		const timer = setTimeout(() => {
			this.#logger.warn(
				{ waitedMs: LISTENER_MS },
				"a listener of a turn's end is not done; the conversation goes on",
			);
			resolve();
		}, LISTENER_MS);
		return Promise.race([told.finally(() => clearTimeout(timer)), promise]);
	}
}
