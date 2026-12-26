import { tmpdir } from "node:os";

/** What bounds the work of the Builder. A test shortens them. */
export const BUILDER = {
	/** The longest one call of the model takes. */
	callMs: 120_000,
	/** Calls of the model per build, including retries without a picture. */
	calls: 18,
	/** The longest a plan thinks, or is built. */
	runMs: 600_000,
	/** Including the time in the queue for a browser. */
	wallMs: 30 * 60_000,
	/** How often an answer that is no plan, or no code of a part, is asked for again. */
	reshapes: 2,
	/** How often a plan that fails the checks is sent back. */
	repairs: 2,
	/** How often a build has code repaired that failed when it was tried. */
	rounds: 3,
	/** Requests of one owner in an hour. */
	hourly: 20,
	knightHourly: 10,
	knightSpaces: 25,
	/** Follow a job owned by another process. */
	watchMs: 5_000,
	/** How long a run belongs to its process without a word from it, and how often it gives one. */
	leaseMs: 30_000,
	beatMs: 10_000,
	/** How often a process looks for runs that nobody has any more. */
	sweepMs: 15_000,
	cleanMs: 60 * 60_000,
	checkRoot: tmpdir,
	/** The rows of the talk that the model reads. */
	log: 12,
	/** The turns, and the versions, that a page gets at once. */
	turns: 40,
	versions: 100,
	/** How long one query may take while a plan is joined to the data. */
	queryMs: 5_000,
};
