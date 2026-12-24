import type { PlanTurn } from "../../../src/api-types.ts";

/**
 * A plan with what else changes by it, by name: live pages other than the one
 * drawn, kinds of record, and other new pages. A server from before it tells of this leaves it out.
 */
export type PlanAlso = PlanTurn & {
	also?: { pages: string[]; kinds: string[]; added: string[] };
};
