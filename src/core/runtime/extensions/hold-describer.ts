import { messages } from "../../i18n/index.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import { hasHoldRule } from "../../plugin-api/hold-membership.ts";
import {
	type ClassedHold,
	type HoldCheck,
	type HoldContext,
	type HoldDescription,
	higherTier,
	isPromise,
} from "../../plugin-api/holds.ts";
import { runnerShellRule } from "../../runner/runner-holds.ts";
import type { ToolTiers } from "../tool-tiers.ts";
import {
	awaited,
	type Described,
	type HoldTurn,
	type Judged,
	joinApprovers,
	STOPPED,
} from "./hold-lookups.ts";

const FAILED = Symbol("failed description");

/** A held call's description with its classes inside, for the gate to record with the call. */
function withClasses(
	held: ClassedHold | undefined,
): HoldDescription | undefined {
	if (!held) return undefined;
	const { description, classes } = held;
	return typeof description === "string"
		? { text: description, classes }
		: { ...description, classes };
}

/** A description without the classes it names. */
function unclassed(
	description: HoldDescription | undefined,
): HoldDescription | undefined {
	if (typeof description !== "object" || description === null)
		return description;
	const { classes: _classes, ...rest } = description;
	return rest;
}

/**
 * Asks a conversation's holds to describe a call a turn makes, and hands each description on in
 * the order the calls were made, whichever comes back first, so calls made together are held,
 * and their cards opened, in that order.
 */
export class HoldDescriber {
	readonly #holds: HoldCheck;
	readonly #context: HoldContext;
	readonly #timeoutMs: number;
	/** Settles when the descriptions asked for so far have all been used, in the order they were asked. */
	#describing: Promise<void> = Promise.resolve();
	/** Descriptions asked for and not used yet. */
	#undescribed = 0;

	/** A hold that looks things up gets `timeoutMs` to answer before its call is held under a generic description. */
	constructor(holds: HoldCheck, context: HoldContext, timeoutMs: number) {
		this.#holds = holds;
		this.#context = context;
		this.#timeoutMs = timeoutMs;
	}

	/**
	 * The call's description with the approvers the holds name, handed to `use` when every
	 * description asked for before it has been used; at once when none is outstanding and the
	 * holds answered at once. The holds must have an `inTurn` check.
	 */
	describe<R>(
		tool: string,
		input: Record<string, unknown>,
		turn: HoldTurn,
		use: (judged: Judged) => R,
	): R | Promise<R> {
		const controller = new AbortController();
		if (turn.signal?.aborted) controller.abort();
		let owner = false;
		let answer: ReturnType<NonNullable<HoldCheck["inTurn"]>>;
		try {
			const actor = turn.toolTurn(controller.signal);
			owner = actor.speaker?.tier === "owner";
			answer = this.#ask(tool, input, actor);
		} catch {
			if (turn.exact) return use(STOPPED);
			answer = this.#fallback(tool, input, owner);
		}
		const found: Described | Promise<Described> = isPromise(answer)
			? awaited<HoldDescription | undefined | typeof FAILED>(
					answer,
					turn.exact ? STOPPED : FAILED,
					controller,
					turn.signal,
					this.#timeoutMs,
				).then((result) =>
					result === FAILED ? this.#fallback(tool, input, owner) : result,
				)
			: answer;
		return this.#inOrder(
			joinApprovers(
				found,
				{
					holds: this.#holds,
					context: this.#context,
					timeoutMs: this.#timeoutMs,
				},
				tool,
				input,
				turn,
			),
			use,
		);
	}

	/** Only a single, fully described registration is in scope. A later failed rule
	 * leaves its name in the classes; never treat that as a proven compound policy. */
	async inspectExact(
		tool: string,
		input: Record<string, unknown>,
		turn: HoldTurn,
		tiers?: ToolTiers,
		purpose: "turn" | "live" | "receipt" = "turn",
	) {
		if (!tiers || !this.#holds.inTurnWithClasses) return;
		// Only the turn opens ordered cards. A read-only policy check must not
		// wait behind the very invocation the reader is trying to stop.
		const inspector =
			purpose === "turn"
				? this
				: new HoldDescriber(this.#holds, this.#context, this.#timeoutMs);
		const judgment = await inspector.describe(
			tool,
			structuredClone(input),
			{ ...turn, exact: true },
			(found) => found,
		);
		if (judgment === undefined) turn.unheld?.();
		if (
			!judgment ||
			judgment === STOPPED ||
			(purpose !== "receipt" && judgment.supersede?.aborted) ||
			!judgment.action.trim() ||
			judgment.classes?.length !== 1 ||
			judgment.classes[0] !== `tool:${tool}`
		)
			return;
		const toolTier = tiers.minTier(tool);
		const ruleTier = this.#holds.approvalTier?.(tool, input, this.#context);
		return {
			...judgment,
			toolTier,
			minTier: higherTier(toolTier, ruleTier) ?? toolTier,
		};
	}

	/** Recheck only the registered, synchronous runner policy: classesOf would
	 * ask the failed rule again. Its bare name preserves the runner tier for
	 * text confirmations, only on personal calls that cannot use yolo. */
	#fallback(
		tool: string,
		input: Record<string, unknown>,
		owner: boolean,
	): HoldDescription {
		const text = messages().holdGeneric(tool);
		if (
			owner ||
			!hasHoldRule(this.#holds, runnerShellRule) ||
			runnerShellRule.describe(tool, input, this.#context) === undefined
		)
			return text;
		return { text, approval: "speaker", classes: [runnerShellRule.name] };
	}

	/** The holds' answer for the call, with its classes in the description when the holds report them. */
	#ask(
		tool: string,
		input: Record<string, unknown>,
		toolTurn: ToolTurn,
	): HoldDescription | undefined | Promise<HoldDescription | undefined> {
		const classed = this.#holds.inTurnWithClasses;
		if (!classed) {
			// A check that does not vouch for its classes has none: yolo mode cards its calls.
			const answer = this.#holds.inTurn?.call(
				this.#holds,
				tool,
				input,
				this.#context,
				toolTurn,
			);
			return isPromise(answer) ? answer.then(unclassed) : unclassed(answer);
		}
		const answer = classed.call(
			this.#holds,
			tool,
			input,
			this.#context,
			toolTurn,
		);
		return isPromise(answer) ? answer.then(withClasses) : withClasses(answer);
	}

	#inOrder<T, R>(
		described: T | Promise<T>,
		use: (described: T) => R,
	): R | Promise<R> {
		if (this.#undescribed === 0 && !isPromise(described)) return use(described);
		this.#undescribed++;
		const used = this.#describing.then(() => described).then(use);
		this.#describing = used.then(
			() => {
				this.#undescribed--;
			},
			() => {
				this.#undescribed--;
			},
		);
		return used;
	}
}
