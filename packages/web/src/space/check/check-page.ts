import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SpaceChecker } from "../../options-types.ts";
import { PAGE_HEADERS, SECURITY_HEADERS } from "../../page-headers.ts";
import { BUILDER } from "../builder/limits.ts";
import { type FrameCode, frameDocument } from "../frame/document.ts";
import { readAnswer } from "./report.ts";
import { CHECK_PREFIX } from "./sweep.ts";
import type {
	CheckAnswer,
	CheckJob,
	CheckReport,
	CheckSpace,
} from "./types.ts";

/** How long the runner goes on opening pages, and how long all of it may take. */
const BUDGET_MS = 65_000;
const WALL_MS = 90_000;
const ANSWER_BYTES = 2 * 1024 * 1024;

export interface PageCheck {
	space: CheckSpace;
	/** The parts on the page that are tried, each with its test. */
	parts: CheckJob["parts"];
	/** The code of every custom part on the page, by its hash. */
	codes: ReadonlyMap<string, FrameCode>;
}
interface CheckHost {
	owner?: string;
	onQueue?(waiting: boolean): void;
	checker: SpaceChecker;
	/** Where `scripts/build-check.ts` left the page of the check and its runner. */
	built: string;
	signal: AbortSignal;
}

/** Nothing could be tried, twice in a row, and no code has a share in it. */
export class CheckerBroken extends Error {
	override readonly name = "CheckerBroken";
}

/**
 * Tries one page of a definition in the sealed browser: layer B. What goes in is the definition, the
 * code and invented records, in a folder of its own that is gone afterwards. A runner that is
 * broken is asked once more, and then says so by a `CheckerBroken`.
 */
export async function checkPage(
	check: PageCheck,
	host: CheckHost,
): Promise<CheckReport> {
	const first = await attempt(check, host);
	if (!("broken" in first)) return first;
	const again = await attempt(check, host);
	if (!("broken" in again)) return again;
	const [part] = check.parts;
	// It ran twice, and used up all the time or memory there is both times.
	if (first.late && again.late && part)
		return {
			failures: [
				{
					check: "slow",
					page: check.space.page,
					...(check.parts.length === 1 && { part: part.el }),
					width: 390,
					look: "day",
					data: "sample",
					said: "the check of the page came to no end: something in it takes all the time or memory there is",
				},
			],
			loads: 1,
			ms: WALL_MS,
		};
	throw new CheckerBroken(again.broken);
}

const besides = (
	{ def, page }: CheckSpace,
	parts: CheckJob["parts"],
): CheckJob["beside"] =>
	Object.entries(def.pages.find(({ id }) => id === page)?.els ?? {}).flatMap(
		([id, { type }]) =>
			type === "Custom" && !parts.some(({ el }) => el === id) ? id : [],
	);

type Attempt =
	| Exclude<CheckAnswer, { broken: string }>
	| { broken: string; late?: boolean };

async function attempt(
	{ space, parts, codes }: PageCheck,
	{ checker, built, signal, owner, onQueue }: CheckHost,
): Promise<Attempt> {
	const job: CheckJob = {
		space,
		parts,
		beside: besides(space, parts),
		frames: Object.fromEntries(
			[...codes].map(([hash, code]) => [hash, frameDocument(code)]),
		),
		headers: { ...SECURITY_HEADERS, ...PAGE_HEADERS },
		budgetMs: BUDGET_MS,
	};
	const dir = await mkdtemp(join(BUILDER.checkRoot(), CHECK_PREFIX));
	try {
		for (const name of await readdir(built))
			await copyFile(join(built, name), join(dir, name));
		await writeFile(join(dir, "job.json"), JSON.stringify(job));
		const bytes = await checker.run({
			...(owner && { owner }),
			...(onQueue && { onQueue }),
			dir,
			script: "run.mjs",
			signal,
			timeoutMs: WALL_MS,
			maxBytes: ANSWER_BYTES,
		});
		return readAnswer(bytes);
	} catch (error) {
		signal.throwIfAborted();
		return {
			broken: error instanceof Error ? error.message : `${error}`,
			// The one of `SealedBrowserError`, which this package does not know.
			late: (error as { reason?: unknown } | null)?.reason === "timeout",
		};
	} finally {
		onQueue?.(false);
		await rm(dir, { recursive: true, force: true });
	}
}
