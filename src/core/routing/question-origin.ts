import { AsyncLocalStorage } from "node:async_hooks";
import type { TurnRequest } from "../domain/ports.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import type { TurnHandle } from "../domain/turn.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import type { TaskLedger } from "../modules/task-ledger/ledger-port.ts";

type Source = Pick<
	TurnRequest,
	"channel" | "speaker" | "agent" | "provenance" | "messageSource" | "byMessage"
>;
type Asking = Source & { handle: TurnHandle; active: boolean };

// A surface and the host can load different copies of core. Store no question text or answer here.
const key = Symbol.for("pi-roundtable.question-origin.v1");
const realm: typeof globalThis & { [key]?: AsyncLocalStorage<Asking> } =
	globalThis;
const current = realm[key] ?? new AsyncLocalStorage<Asking>();
if (!realm[key]) Object.defineProperty(realm, key, { value: current });

/** Only the pipeline running the turn supplies its source, including for replies posted after the model stops. */
export async function withQuestionSource<T>(
	source: Source,
	handle: TurnHandle,
	run: () => Promise<T>,
): Promise<T> {
	const { channel, speaker, agent, byMessage, messageSource, provenance } =
		source;
	const turn = {
		channel,
		speaker,
		agent,
		byMessage,
		messageSource,
		provenance,
		handle,
		active: true,
	};
	try {
		return await current.run(turn, run);
	} finally {
		turn.active = false;
	}
}

/** Snapshot the origin when a question is posted. Only a task needs an asynchronous ledger check. */
export function ownQuestion(channel: ChannelKey): boolean;
export function ownQuestion(
	channel: ChannelKey,
	ledger: TaskLedger | undefined,
): boolean | Promise<boolean>;
export function ownQuestion(channel: ChannelKey, ledger?: TaskLedger) {
	const turn = current.getStore();
	if (
		!turn?.active ||
		turn.channel !== channel ||
		turn.handle.cause ||
		turn.handle.generated
	)
		return false;
	const { agent, speaker, byMessage, messageSource, provenance } = turn;
	if (
		!speaker.principalId ||
		speaker.principalId === SYSTEM_PRINCIPAL ||
		speaker.tier !== "owner"
	)
		return false;
	if (agent?.task)
		return (
			ledger?.ownWork?.({ speaker, channel, agent }).then(Boolean) ?? false
		);
	return !provenance && Boolean(messageSource ?? byMessage);
}
