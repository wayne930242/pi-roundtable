import { frameHeaders } from "./policy.ts";

export const TRIAL_LIMITS = {
	/** How long a test may take. */
	lifeMs: 30_000,
	/** How many tests one person, and all together, may have open. */
	each: 4,
	all: 200,
} as const;

/** The two frames of a test. The one is held by the header a part relies on, the other is not. */
export const TRIAL_FRAMES = ["guarded", "control"] as const;
type TrialFrame = (typeof TRIAL_FRAMES)[number];
/** Whether each frame got to where it was to be stopped from getting. */
export type TrialResult = Record<TrialFrame, boolean>;

interface Trial {
	who: string;
	until: number;
	/** Not there before the frame was served. */
	arrived: Partial<TrialResult>;
}

/**
 * Harmless, and always the same: once it stands, it moves to an address of our own server below
 * its own, which names its test. The entry it had in the tab's history is the one it keeps.
 */
const SCRIPT = `"use strict";addEventListener("load",()=>setTimeout(()=>location.replace(location.pathname+"/arrived"),0));`;
const BODY = `<!doctype html><meta charset="utf-8"><title>-</title><script>${SCRIPT}</script>`;

/**
 * The policy of a part, word for word, with one word more: the frame stays of our own origin. Its
 * move then carries the login, without which nothing here answers, and a proxy in front of the
 * server may not even pass it on. Nothing but our own script can run in it.
 */
function trialHeaders(frame: TrialFrame): Record<string, string> {
	const headers = frameHeaders(SCRIPT);
	const policy = headers["content-security-policy"] ?? "";
	headers["content-security-policy"] = policy.replace(
		/^sandbox allow-scripts;/,
		"sandbox allow-scripts allow-same-origin;",
	);
	if (frame === "control") delete headers["connection-allowlist"];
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
	start(who: string): { test: string } | undefined {
		const now = this.now();
		for (const [id, { until }] of this.#open)
			if (until <= now) this.#open.delete(id);
		const own = [...this.#open.values()].filter((one) => one.who === who);
		if (own.length >= TRIAL_LIMITS.each || this.#open.size >= TRIAL_LIMITS.all)
			return undefined;
		const test = crypto.randomUUID() as string;
		const until = now + TRIAL_LIMITS.lifeMs;
		this.#open.set(test, { who, until, arrived: {} });
		return { test };
	}

	/** The document of one of its frames, once. */
	page(who: string, test: string, frame: string) {
		const trial = this.#of(who, test);
		if (!trial || !isFrame(frame) || frame in trial.arrived) return undefined;
		trial.arrived[frame] = false;
		return { body: BODY, headers: trialHeaders(frame) };
	}

	/** That frame got here. The caller answers the same whether it was awaited or not. */
	arrived(who: string, test: string, frame: string): void {
		const trial = this.#of(who, test);
		if (trial && isFrame(frame) && frame in trial.arrived)
			trial.arrived[frame] = true;
	}

	/** Ends the test and tells who arrived. */
	finish(who: string, test: string): TrialResult | undefined {
		const trial = this.#of(who, test);
		if (!trial) return undefined;
		this.#open.delete(test);
		const { guarded = false, control = false } = trial.arrived;
		return { guarded, control };
	}

	#of(who: string, test: string): Trial | undefined {
		const trial = this.#open.get(test);
		return trial?.who === who && trial.until > this.now() ? trial : undefined;
	}
}

const isFrame = (name: string): name is TrialFrame =>
	(TRIAL_FRAMES as readonly string[]).includes(name);
