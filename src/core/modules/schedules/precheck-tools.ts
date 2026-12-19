import { messages } from "../../i18n/index.ts";
import type { Tier } from "../../identity/speakers.ts";
import { exactContexts } from "../../plugin-api/hold-proofs.ts";
import {
	type HoldCheck,
	type HoldContext,
	type HoldRule,
	higherTier,
} from "../../plugin-api/holds.ts";
import type { ToolTiers } from "../../runtime/tool-tiers.ts";
import {
	type JudgedScriptCall,
	judgedScriptCalls,
} from "./precheck-judgments.ts";
import type { PrecheckRegistry } from "./prechecks.ts";
import {
	describeSave,
	type SaveScope,
	saveAudience,
} from "./schedule-save-approvals.ts";

export {
	type PrecheckTool,
	precheckScriptTools,
} from "./precheck-judgments.ts";
export {
	checkPrecheckScript,
	PRECHECK_SCRIPT_CHARS,
	type PrecheckScriptCall,
	readPrecheckScript,
} from "./precheck-script.ts";

const SCHEDULE_TOOLS = new Set(["schedule_create", "schedule_update"]);

/**
 * Holds saving a precheck script that calls a held tool, so it is approved once, as each of its
 * calls would be, by someone who could approve those calls; the scheduled runs then do not ask
 * again. Contributed by the schedule tools' plugin; `holds` is the host's whole chain and `tiers`
 * the host's tool tiers, read when a call is judged.
 */
export function precheckScriptHoldRule(options: {
	prechecks: () => Partial<Pick<PrecheckRegistry, "scriptRunner">> | undefined;
	holds: () => HoldCheck;
	tiers?: () => ToolTiers;
	saves?: SaveScope;
}): HoldRule {
	let judging = false;
	/** The held calls a script being saved makes, each with the name the hold rules know its tool by and its input. */
	const scriptCalls = (
		tool: string,
		input: Record<string, unknown>,
		context: HoldContext,
	): (JudgedScriptCall & { held: string })[] => {
		const script = input.precheck_script;
		if (!SCHEDULE_TOOLS.has(tool) || typeof script !== "string" || judging)
			return [];
		const runner = options.prechecks()?.scriptRunner?.();
		if (!runner) return [];
		judging = true;
		try {
			return judgedScriptCalls(script, {
				toolName: (server, name) => runner.toolName(server, name),
				holds: options.holds(),
				context,
			}).filter(
				(call): call is JudgedScriptCall & { held: string } => !!call.held,
			);
		} catch (error) {
			if (exactContexts.has(context)) throw error;
			// The tool refuses the script itself, with the reason.
			return [];
		} finally {
			judging = false;
		}
	};
	/** The held tools a script being saved calls, once each, by the names the hold rules know them by. */
	const heldCalls = (
		tool: string,
		input: Record<string, unknown>,
		context: HoldContext,
	): { name: string; held: string }[] => {
		const seen = new Set<string>();
		return scriptCalls(tool, input, context).filter((call) => {
			if (seen.has(call.name)) return false;
			seen.add(call.name);
			return true;
		});
	};
	const rule: HoldRule = {
		name: "precheck-scripts",
		relay: true,
		describe(tool, input, context) {
			const held = heldCalls(tool, input, context);
			if (held.length === 0) return undefined;
			return messages().precheckScriptHeld(
				{
					...(typeof input.title === "string" && input.title
						? { title: input.title }
						: {}),
					...(typeof input.id === "number" ? { id: input.id } : {}),
				},
				held.map((call) => call.held),
			);
		},
		// The classes of every held call the script makes, so yolo mode approves saving it only when it
		// would approve each of them: a scheduled run makes them with no one to ask. A call no rule
		// classes gives the name of the rule that holds it, or of this rule when none is known.
		holdClasses(tool, input, context) {
			const holds = options.holds();
			return scriptCalls(tool, input, context).flatMap((call) => {
				const own = holds.classesOf?.(call.name, call.input, context) ?? [];
				// A call computed when the script runs may be held for more than its rules say now, so it
				// is also unclassed: under its own rules' bare names, or the rule that may hold it.
				if (own.length > 0 && call.literal) return own;
				const may = holds.mayHold?.(call.name);
				const bare = own.map((id) => id.split(".")[0] as string);
				if (own.length > 0) return [...own, ...new Set(bare.concat(may ?? []))];
				return [may ?? "precheck-scripts"];
			});
		},
		// Whoever approves must be able to approve each held call the script makes.
		approvalTier(tool, input, context) {
			const tiers = options.tiers?.();
			return heldCalls(tool, input, context).reduce<Tier | undefined>(
				(tier, call) =>
					higherTier(tier, tiers ? tiers.minTier(call.name) : "owner"),
				undefined,
			);
		},
		mayName: (tool) => SCHEDULE_TOOLS.has(tool),
		// Whoever approves must also be named for each held call the script makes: the principals
		// every call names, and, where a call's approvers cannot be read, the owners alone.
		approversInTurn(tool, input, context, turn) {
			const sealed = saveAudience(context);
			if (sealed && SCHEDULE_TOOLS.has(tool)) return sealed.ids;
			const calls = scriptCalls(tool, input, context);
			const holds = options.holds();
			const lookup = holds.approversInTurn;
			if (calls.length === 0 || !lookup) return undefined;
			return Promise.all(
				calls.map(async (call) => {
					try {
						// A script's computed arguments are not known now, so its call is judged by none.
						const named = await lookup.call(
							holds,
							call.name,
							call.input,
							context,
							turn,
						);
						// A rule that answers by the arguments may name approvers once they are known:
						// until then only the owners can stand for them.
						return named === undefined &&
							!call.literal &&
							holds.mayName?.(call.name) !== undefined
							? []
							: named;
					} catch (error) {
						if (exactContexts.has(context)) throw error;
						return [];
					}
				}),
			).then((lists) => {
				const named = lists.filter(
					(list): list is readonly string[] => list !== undefined,
				);
				const [first, ...rest] = named;
				if (!first) return undefined;
				return first.filter((id) => rest.every((list) => list.includes(id)));
			});
		},
	};
	const { saves } = options;
	if (saves)
		rule.describeInTurn = (tool, input, context, turn) => {
			const legacy = rule.describe(tool, input, context);
			return legacy && exactContexts.has(context)
				? describeSave(
						saves,
						options.holds(),
						options.tiers?.(),
						tool,
						input,
						context,
						turn,
					)
				: legacy;
		};
	return rule;
}
