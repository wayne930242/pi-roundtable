import { isDeepStrictEqual } from "node:util";
import { TIERS, type Tier } from "../../identity/speakers.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import {
	commonApprovers,
	exactContexts,
	provenRules,
} from "../../plugin-api/hold-proofs.ts";
import {
	type HoldCheck,
	type HoldContext,
	type HoldDescription,
	type HoldRule,
	higherTier,
	validClasses,
} from "../../plugin-api/holds.ts";
import { InvalidOperation } from "../approval-record.ts";
import type { ToolTiers } from "../tool-tiers.ts";
import { conditionsOf } from "./exact-conditions.ts";
import { notifyDeclined } from "./gate-refusals.ts";
import {
	awaited,
	type HoldTurn,
	type Judgment,
	STOPPED,
} from "./hold-lookups.ts";

interface Reason extends Judgment {
	classes: readonly string[];
}

/** Validate before the legacy fallbacks can erase a failure. Snapshot each answer
 * before a later rule can change a list or description it returned. */
function reasonOf(
	value: HoldDescription,
	rule: HoldRule,
	names: Set<string>,
	tool: string,
	input: Record<string, unknown>,
	context: HoldContext,
): Reason {
	const { text, copy, approval, supersede, onDeclined, classes } =
		typeof value === "string" ? { text: value } : value;
	if (
		typeof text !== "string" ||
		!text.trim() ||
		(copy !== undefined &&
			(!copy ||
				typeof copy.text !== "string" ||
				!copy.text.trim() ||
				(copy.label !== undefined && typeof copy.label !== "string"))) ||
		(approval !== undefined && approval !== "speaker") ||
		(supersede !== undefined && !(supersede instanceof AbortSignal)) ||
		(onDeclined !== undefined && typeof onDeclined !== "function") ||
		(classes !== undefined && !Array.isArray(classes))
	)
		throw new InvalidOperation();
	const reported = classes?.length
		? classes
		: rule.holdClasses?.(tool, input, context);
	const ids = validClasses(reported, rule, names);
	if (
		reported !== undefined &&
		(!Array.isArray(reported) ||
			(rule.yolo !== "never" &&
				[...reported].some(
					(id) => typeof id !== "string" || !ids.includes(id),
				)))
	)
		throw new InvalidOperation();
	return {
		action: text,
		classes: ids,
		...(copy ? { copy: structuredClone(copy) } : {}),
		...(approval === "speaker" ? { speakerOnly: true } : {}),
		...(supersede ? { supersede } : {}),
		...(onDeclined ? { onDeclined } : {}),
	};
}

function evidence(reason: Reason) {
	const { supersede, onDeclined, ...data } = reason;
	return { ...data, withdraw: !!supersede, decline: !!onDeclined };
}

/** Use the chain's class and audience semantics, not its lossy first description,
 * deduplicated classes or fallback-to-owner result. Only a complete negative
 * description pass is unheld. An unproven chain never reaches that branch. */
export async function exactPolicy(
	holds: HoldCheck,
	context: HoldContext,
	timeoutMs: number,
	tool: string,
	input: Record<string, unknown>,
	turn: HoldTurn,
	tiers: ToolTiers,
) {
	const rules = provenRules(holds);
	if (!rules || turn.signal?.aborted) return STOPPED;
	const names = new Set(rules.map((rule) => rule.name));
	const declared = turn.holdRules ?? [`tool:${tool}`];
	const scope = Object.freeze({ ...context });
	exactContexts.add(scope);
	const lookup = <T>(run: (turn: ToolTurn) => Promise<T>) => {
		const controller = new AbortController();
		return awaited(
			run(turn.toolTurn(controller.signal)),
			STOPPED,
			controller,
			turn.signal,
			timeoutMs,
		);
	};
	const reasons = new Map<HoldRule, Reason>();
	const described = await lookup(async (turn) => {
		for (const rule of rules) {
			turn.signal?.throwIfAborted();
			const args = structuredClone(input);
			const found = rule.describeInTurn
				? await rule.describeInTurn(tool, args, scope, turn)
				: rule.describe(tool, args, scope);
			if (found !== undefined)
				reasons.set(rule, reasonOf(found, rule, names, tool, args, scope));
			if (!isDeepStrictEqual(args, input)) throw new InvalidOperation();
		}
	});
	if (
		described === STOPPED ||
		!provenRules(holds) ||
		!isDeepStrictEqual(context, scope)
	)
		return STOPPED;
	if (!reasons.size) return undefined;
	if (
		!isDeepStrictEqual(
			[...reasons.keys()].map((rule) => rule.name),
			declared,
		)
	)
		return STOPPED;
	const lists = await lookup((turn) =>
		Promise.all(
			rules.map(async (rule) => {
				const args = structuredClone(input);
				const list = await rule.approversInTurn?.(tool, args, scope, turn);
				if (!isDeepStrictEqual(args, input)) throw new InvalidOperation();
				if (list === undefined) return;
				if (
					!Array.isArray(list) ||
					[...list].some((id) => typeof id !== "string" || !id.trim())
				)
					throw new InvalidOperation();
				return [...list];
			}),
		),
	);
	if (lists === STOPPED) return STOPPED;
	const toolTier = tiers.minTier(tool);
	let minTier: Tier = toolTier;
	const contributions = rules.flatMap((rule, i) => {
		const reason = reasons.get(rule);
		const args = structuredClone(input);
		const tier = rule.approvalTier?.(tool, args, scope);
		if (
			!isDeepStrictEqual(args, input) ||
			(tier !== undefined && !TIERS.includes(tier))
		)
			throw new InvalidOperation();
		const approvers = lists[i];
		if (!reason && tier === undefined && approvers === undefined) return [];
		minTier = higherTier(minTier, tier) ?? minTier;
		return [
			{
				name: rule.name,
				relay: !!rule.relay,
				never: rule.yolo === "never",
				...(reason ? { reason: evidence(reason) } : {}),
				tier,
				approvers,
			},
		];
	});
	const held = [...reasons.values()];
	const signals = held.flatMap((r) => r.supersede ?? []);
	const declines = held.flatMap((r) => r.onDeclined ?? []);
	const copies = held.flatMap((r) => r.copy ?? []);
	if (
		copies.some((c) => !isDeepStrictEqual(c, copies[0])) ||
		!provenRules(holds) ||
		!isDeepStrictEqual(context, scope)
	)
		return STOPPED;
	const approvers = commonApprovers(lists);
	return {
		...conditionsOf(scope),
		contributions,
		toolTier,
		minTier,
		action: held.map((r) => r.action).join("\n"),
		classes: [...new Set(held.flatMap((r) => r.classes))],
		...(copies[0] ? { copy: copies[0] } : {}),
		...(approvers ? { approvers } : {}),
		...(held.some((r) => r.speakerOnly) ? { speakerOnly: true as const } : {}),
		...(signals.length ? { supersede: AbortSignal.any(signals) } : {}),
		...(declines.length
			? { onDeclined: () => declines.forEach(notifyDeclined) }
			: {}),
	};
}
