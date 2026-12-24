import type { FrameElement, PageWindow } from "./page.ts";

export const BURDEN = {
	/** Of this much time, a part may keep the page waiting for so much. */
	windowMs: 10_000,
	mostMs: 6_000,
} as const;

interface LongWork {
	readonly duration: number;
	readonly attribution?: readonly { readonly containerName?: string }[];
}
let names = 0;

/**
 * Whether one part keeps the page from its own work, where the two share a thread: it may well
 * answer each ping between two long turns. Chromium names the frame in which a long piece of work
 * was done, so neither a slow phone nor a page in the background counts against a part. Where the
 * frame has a process of its own the page never waits for it, and nothing is told.
 */
export function watchBurden(
	frame: FrameElement,
	page: PageWindow,
	now: () => number,
	onHeavy: () => void,
): () => void {
	const { PerformanceObserver } = page;
	if (!PerformanceObserver) return () => undefined;
	names += 1;
	const name = `part-${names}`;
	frame.name = name;
	let work: { at: number; ms: number }[] = [];
	const observer = new PerformanceObserver((list) => {
		const at = now();
		for (const { duration, attribution } of list.getEntries() as LongWork[])
			if (attribution?.some((one) => one.containerName === name))
				work.push({ at, ms: duration });
		work = work.filter((one) => at - one.at < BURDEN.windowMs);
		if (work.reduce((sum, { ms }) => sum + ms, 0) > BURDEN.mostMs) onHeavy();
	});
	observer.observe({ type: "longtask" });
	return () => observer.disconnect();
}
