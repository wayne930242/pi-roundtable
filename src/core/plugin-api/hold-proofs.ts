import type {
	HoldCheck,
	HoldContext,
	HoldDescription,
	HoldRule,
} from "./holds.ts";

/** A class union cannot identify which rules actually held a call. Only the
 * original linked chain can supply that evidence. Never infer it from a wrapper. */
const chains = new WeakMap<HoldCheck, () => readonly HoldRule[] | undefined>();
const fields = [
	"name",
	"relay",
	"yolo",
	"describe",
	"describeInTurn",
	"holdClasses",
	"approversInTurn",
	"approvalTier",
	"mayName",
	"mayHold",
] as const;
const hooks = [
	"inTurn",
	"inTurnWithClasses",
	"approversInTurn",
	"approvalTier",
	"classesOf",
	"mayName",
	"mayHold",
] as const;
export function pinHoldChain(check: HoldCheck, rules: readonly HoldRule[]) {
	const methods = hooks.map((key) => check[key]);
	const pinned = rules.map((rule) => ({
		rule,
		values: fields.map((key) => rule[key]),
	}));
	chains.set(check, () => {
		if (
			hooks.every((key, i) => check[key] === methods[i]) &&
			rules.length === pinned.length &&
			pinned.every(
				({ rule, values }, i) =>
					rule === rules[i] &&
					fields.every((key, j) => rule[key] === values[j]),
			)
		)
			return rules;
	});
}
export const provenRules = (check: HoldCheck) => chains.get(check)?.();

/** A relay must propagate lookup failure, not its legacy fallback, when a
 * managed inspection owns this private copy of the hold context. */
export const exactContexts = new WeakSet<HoldContext>();

/** A rule's description, if it gave one, and the rule; a rule whose lookup failed has none. */
export interface Holding {
	description: HoldDescription | undefined;
	rule: HoldRule;
}

/** The first rule supplies the copy, but any holding rule can reserve approval. */
export function classedDescription(
	holding: readonly Holding[],
): HoldDescription | undefined {
	const first = holding.find((h) => h.description !== undefined)?.description;
	if (first === undefined) return;
	const personal = holding.some(
		({ description }) =>
			typeof description === "object" && description?.approval === "speaker",
	);
	if (!personal) return first;
	return {
		...(typeof first === "string" ? { text: first } : first),
		approval: "speaker",
	};
}

/** The principals every list names, in the first list's order; undefined when there are no lists. */
export function commonApprovers(
	lists: readonly (readonly string[] | undefined)[],
): readonly string[] | undefined {
	const named = lists.filter((list): list is readonly string[] => !!list);
	const [first, ...rest] = named;
	if (!first) return undefined;
	return first.filter((id) => rest.every((list) => list.includes(id)));
}
