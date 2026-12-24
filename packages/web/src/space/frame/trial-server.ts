import { frameHeaders } from "./policy.ts";

export const TRIAL_LIMITS = {
	/** How often one test asks the browser. Once, and a request that got lost would be a pass. */
	rounds: 3,
	/** How long a test may take. */
	lifeMs: 30_000,
	/** How many tests one person, and all together, may have open. */
	each: 4,
	all: 200,
} as const;

/** Of a round's two frames the one is held by the header a part relies on, the other is not. */
type Pair<T> = { guarded: T; control: T };
/** Whether each frame of a round got to where it was to be stopped from getting. */
export type TrialResult = Pair<boolean>;
/** What the page is told: for each round the numbers of its two frames. */
export interface TrialStart {
	test: string;
	rounds: Pair<string>[];
}

interface Frame {
	/** The number is all that its address says of it: nothing on the way can tell the two apart. */
	number: string;
	guarded: boolean;
	served: boolean;
	arrived: boolean;
}
interface Trial {
	who: string;
	until: number;
	rounds: Pair<Frame>[];
}

/**
 * Harmless, and always the same: once it stands, it moves to an address of our own server below
 * its own, which holds its number. The entry it had in the tab's history is the one it keeps.
 */
const SCRIPT = `"use strict";addEventListener("load",()=>setTimeout(()=>location.replace(location.pathname+"/arrived"),0));`;
const BODY = `<!doctype html><meta charset="utf-8"><title>-</title><script>${SCRIPT}</script>`;

/**
 * The policy of a part, word for word, with one word more: the frame stays of our own origin. Its
 * move then carries the login, without which nothing here answers, and a proxy in front of the
 * server may not even pass it on. Nothing but our own script can run in it.
 */
function trialHeaders(guarded: boolean): Record<string, string> {
	const headers = frameHeaders(SCRIPT);
	const policy = headers["content-security-policy"] ?? "";
	headers["content-security-policy"] = policy.replace(
		/^sandbox allow-scripts;/,
		"sandbox allow-scripts allow-same-origin;",
	);
	if (!guarded) delete headers["connection-allowlist"];
	return headers;
}

/**
 * The server's side of the test whether a browser holds a frame at all; `trial.ts` is the page's.
 * It counts who came, for one person, one time and a short while, and knows nothing else.
 */
export class FrameTrials {
	readonly #open = new Map<string, Trial>();
	constructor(private readonly now: () => number = Date.now) {}

	/** A new test, or nothing where there are too many. */
	start(who: string): TrialStart | undefined {
		const now = this.now();
		for (const [id, { until }] of this.#open)
			if (until <= now) this.#open.delete(id);
		const own = [...this.#open.values()].filter((one) => one.who === who);
		if (own.length >= TRIAL_LIMITS.each || this.#open.size >= TRIAL_LIMITS.all)
			return undefined;
		const test = crypto.randomUUID() as string;
		const rounds = Array.from({ length: TRIAL_LIMITS.rounds }, () => ({
			guarded: newFrame(true),
			control: newFrame(false),
		}));
		this.#open.set(test, { who, until: now + TRIAL_LIMITS.lifeMs, rounds });
		return { test, rounds: rounds.map((round) => each(round, numberOf)) };
	}

	/** The document of one of its frames, once. */
	page(who: string, test: string, number: string) {
		const frame = this.#frame(number, this.#of(who, test));
		if (!frame || frame.served) return undefined;
		frame.served = true;
		return { body: BODY, headers: trialHeaders(frame.guarded) };
	}

	/**
	 * The frame with this number got here. The number alone counts: whatever else could go wrong with
	 * the request, such as a login that just ended, would make silence of an arrival. The caller
	 * answers the same whether it was awaited or not.
	 */
	arrived(number: string): void {
		const now = this.now();
		for (const trial of this.#open.values()) {
			if (trial.until <= now) continue;
			const frame = this.#frame(number, trial);
			if (frame?.served) frame.arrived = true;
		}
	}

	/** Ends the test and tells who arrived. */
	finish(who: string, test: string): { rounds: TrialResult[] } | undefined {
		const trial = this.#of(who, test);
		if (!trial) return undefined;
		this.#open.delete(test);
		return {
			rounds: trial.rounds.map((round) => each(round, hasArrived)),
		};
	}

	#of(who: string, test: string): Trial | undefined {
		const trial = this.#open.get(test);
		return trial?.who === who && trial.until > this.now() ? trial : undefined;
	}
	#frame(number: string, trial: Trial | undefined): Frame | undefined {
		return trial?.rounds
			.flatMap(({ guarded, control }) => [guarded, control])
			.find((frame) => frame.number === number);
	}
}

const newFrame = (guarded: boolean): Frame => ({
	number: crypto.randomUUID(),
	guarded,
	served: false,
	arrived: false,
});
const numberOf = ({ number }: Frame) => number;
const hasArrived = ({ arrived }: Frame) => arrived;
const each = <T>(
	{ guarded, control }: Pair<Frame>,
	of: (frame: Frame) => T,
): Pair<T> => ({ guarded: of(guarded), control: of(control) });
