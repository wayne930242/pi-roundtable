import type { CheckName, Point } from "./types.ts";

export interface Measured {
	check: Extract<
		CheckName,
		"overflow" | "text_cut" | "text_overlap" | "too_small"
	>;
	said: string;
}
/** What the runner asks in the frame of a part, of a script in a world of its own there. */
export interface Measures {
	/** What of its look is wrong now. */
	looks(): Measured[];
	/** How many controls it has now; the numbers below are of these. */
	controls(): number;
	/** Which one has the focus; -1 for none. */
	active(): number;
	/** The controls that Tab should have come to and has not, in words. */
	unreached(reached: readonly number[]): string[];
	text(): string;
	/** Brings a node into view and tells where its middle is. */
	place(node: unknown): Point | undefined;
	/** What lies over a node at this place, in words; empty for nothing. */
	over(node: unknown, x: number, y: number): string;
}
