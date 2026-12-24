import type { PageWindow } from "./page.ts";

export const BURDEN = {
	/** Of this much time, a part may keep the page waiting for so much. */
	windowMs: 10_000,
	mostMs: 6_000,
} as const;

export interface Burden {
	/** The part's boot says that the code was at work for so long. */
	busy(ms: number): void;
	stop(): void;
}

/**
 * Whether one part keeps the page from its own work, where the two share a thread: it may well
 * answer each ping between two long turns. Chromium tells the page of each long piece of work, but
 * for a timer in the frame it names nobody. So two have to agree: the page was kept waiting, and
 * the part's own boot counted as much work of the code. A slow phone, a neighbour and the page
 * itself are then not held against a part, nor is a part that has a process of its own.
 */
export function watchBurden(
	page: PageWindow,
	now: () => number,
	onHeavy: () => void,
): Burden {
	const kept = lately(now);
	const worked = lately(now);
	const weigh = () => {
		if (Math.min(kept.sum(), worked.sum()) > BURDEN.mostMs) onHeavy();
	};
	const { PerformanceObserver } = page;
	const observer =
		PerformanceObserver &&
		new PerformanceObserver((list) => {
			for (const { duration } of list.getEntries()) kept.add(duration);
			weigh();
		});
	observer?.observe({ type: "longtask" });
	return {
		busy(ms) {
			worked.add(ms);
			weigh();
		},
		stop: () => observer?.disconnect(),
	};
}

/** The sum of what was added within the window. */
function lately(now: () => number) {
	let all: { at: number; ms: number }[] = [];
	return {
		add: (ms: number) => all.push({ at: now(), ms }),
		sum() {
			const at = now();
			all = all.filter((one) => at - one.at < BURDEN.windowMs);
			return all.reduce((sum, { ms }) => sum + ms, 0);
		},
	};
}
