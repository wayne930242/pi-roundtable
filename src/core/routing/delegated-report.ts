import type {
	BackgroundTurn,
	ChannelClaim,
	ScheduledOutcome,
} from "../contract/channels.ts";
import type { Speaker } from "../identity/speakers.ts";
import { keepWithdrawal } from "./withdrawal.ts";

/** Neither a caller's reader nor one copied from another turn belongs to this admission. */
export function checkedTurn(turn: BackgroundTurn, speaker: Speaker) {
	const { delegatedAnswer: _discard, ...request } = turn;
	return keepWithdrawal(turn, { ...request, speaker });
}

/** A successful research handoff carries the answer privately up to its first queue entry. */
export class DelegatedReport {
	#answer?: string;

	private constructor(answer: string) {
		this.#answer = answer;
	}

	static create(turn: BackgroundTurn, answer: string): BackgroundTurn {
		return Object.assign(new DelegatedReport(answer), turn);
	}

	/** Take even if the queue later refuses this report: re-submission is a different turn. */
	static take(turn: BackgroundTurn) {
		if (!(#answer in turn)) return undefined;
		let answer = turn.#answer;
		turn.#answer = undefined;
		if (answer === undefined) return undefined;
		const {
			channel,
			turnId,
			target,
			author: { principalId, id },
		} = turn;
		return async (
			admitted: BackgroundTurn,
			deliver: NonNullable<ChannelClaim["background"]>,
			current: () => boolean,
		): Promise<ScheduledOutcome> => {
			function matches() {
				return (
					admitted.channel === channel &&
					admitted.target === target &&
					admitted.turnId === turnId &&
					admitted.report === true &&
					admitted.provenance === "handoff" &&
					!admitted.approval &&
					admitted.author.principalId === principalId &&
					admitted.author.id === id &&
					admitted.speaker?.principalId === principalId &&
					admitted.speaker.id === id &&
					current()
				);
			}
			if (matches()) {
				const read: NonNullable<BackgroundTurn["delegatedAnswer"]> = function (
					recipient,
					destination,
				) {
					return answer !== undefined &&
						this === admitted &&
						recipient === principalId &&
						destination === channel &&
						matches()
						? answer
						: undefined;
				};
				Object.defineProperty(admitted, "delegatedAnswer", { value: read });
			}
			try {
				return await deliver(admitted);
			} finally {
				answer = undefined;
			}
		};
	}
}
