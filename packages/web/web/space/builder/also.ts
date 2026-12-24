import type { PlanTurn } from "../../../src/api-types.ts";

/**
 * A plan with what else changes by it, by name: other live pages than the one drawn, and kinds of
 * record. A server from before it tells of this leaves it out.
 */
export type PlanAlso = PlanTurn & {
	also?: { pages: string[]; kinds: string[] };
};
