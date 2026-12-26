import { isDeepStrictEqual } from "node:util";
import { ScheduleError } from "../../domain/errors.ts";
import type {
	ChannelKey,
	SessionContext,
	SessionTool,
} from "../../domain/sessions.ts";
import type { TaskName } from "../../domain/task-background.ts";
import { isTaskChannel } from "../../domain/task-channel.ts";
import { messages } from "../../i18n/index.ts";
import { timeZone } from "../../kernel/time.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import { commonApprovers, provenRules } from "../../plugin-api/hold-proofs.ts";
import type { HoldCheck, HoldContext } from "../../plugin-api/holds.ts";
import type { ManagedTool } from "../../plugin-api/managed-approvals.ts";
import { toolHome } from "../../plugin-api/tool-turn.ts";
import { sealConditions } from "../../runtime/extensions/exact-conditions.ts";
import { canonicalJson } from "../../runtime/extensions/held-calls.ts";
import type { ToolTiers } from "../../runtime/tool-tiers.ts";
import {
	type JudgedScriptCall,
	judgedScriptCalls,
} from "./precheck-judgments.ts";
import { scopedTools } from "./precheck-scope.ts";
import { describeRecurrence } from "./recurrence.ts";
import { scheduleContext } from "./schedule-context.ts";
import { digest, planKey } from "./schedule-plan.ts";
import { PgScheduleStore } from "./schedule-store.ts";
import { prepareScheduleSave } from "./schedule-tools.ts";
import type { OwnerSchedules } from "./schedules.ts";

export type SaveScope = (
	session: Pick<SessionContext, "homeChannel" | "agent" | "conversation">,
) => OwnerSchedules & {
	conversations?: () => readonly ChannelKey[];
	/** What to call the task of a task conversation to its owner, who alone reads its cards. */
	taskOf?: (
		channel: ChannelKey,
		principalId: string,
	) => Promise<TaskName | undefined>;
};

/** Synchronous registration pin. The async version (including the actual database row and
 * provider generation) is sealed separately by the same relay, not inferred from this pin. */
export const managedScheduleSave: ManagedTool = {
	version: 1,
	holdRule: "precheck-scripts",
	bind(call) {
		if (typeof call.input.precheck_script !== "string") return;
		return {
			target: digest([
				call.agent?.home ?? call.channel,
				call.speaker.principalId,
				call.tool,
				canonicalJson(call.input),
			]),
			provider: "pg-schedules:precheck-scripts:v1",
		};
	},
};

export function withScheduleSaves(tool: SessionTool): SessionTool {
	const managed = {
		schedule_create: managedScheduleSave,
		schedule_update: managedScheduleSave,
	};
	return {
		...tool,
		managed,
		snapshot: () => ({
			...tool.snapshot(),
			requiredTools: Object.keys(managed),
		}),
	};
}

function changed(): never {
	throw new ScheduleError(
		"the precheck tools or their approval scope could not be verified",
	);
}
const audiences = new WeakMap<HoldContext, { ids?: readonly string[] }>();
export const saveAudience = (context: HoldContext) => audiences.get(context);

/** Keep the per-rule lists as evidence: a changed contributor can leave their intersection
 * unchanged. The existing computed-input owner fallback applies to the combined answer. */
async function restrictions(
	holds: HoldCheck,
	call: JudgedScriptCall,
	context: HoldContext,
	turn: ToolTurn,
) {
	const rules = provenRules(holds) ?? changed();
	const { name, input } = call;
	const parts = await Promise.all(
		rules.map(async (rule) => {
			const args = structuredClone(input);
			const description = rule.describe(name, args, context);
			const tier = rule.approvalTier?.(name, args, context);
			const classes =
				description === undefined
					? undefined
					: rule.holdClasses?.(name, args, context);
			const mayHold = rule.mayHold?.(name);
			const mayName = rule.approversInTurn && (rule.mayName?.(name) ?? true);
			const named = call.held
				? await rule.approversInTurn?.(name, args, context, turn)
				: undefined;
			if (
				!isDeepStrictEqual(args, input) ||
				(named !== undefined &&
					(!Array.isArray(named) ||
						[...named].some((id) => typeof id !== "string" || !id.trim())))
			)
				changed();
			return {
				rule: rule.name,
				yolo: rule.yolo,
				description,
				tier,
				classes,
				mayHold,
				mayName,
				named: named && [...named],
			};
		}),
	);
	const ids = commonApprovers(parts.map((p) => p.named));
	return {
		parts,
		ids:
			call.held &&
			!call.literal &&
			ids === undefined &&
			holds.mayName?.(name) !== undefined
				? []
				: ids,
	};
}

export async function describeSave(
	saves: SaveScope,
	holds: HoldCheck,
	tiers: ToolTiers | undefined,
	tool: string,
	input: Record<string, unknown>,
	context: HoldContext,
	turn: ToolTurn,
) {
	const home = toolHome(turn);
	if (
		!home ||
		!turn.speaker ||
		(tool !== "schedule_create" && tool !== "schedule_update")
	)
		changed();
	const schedules = saves(home);
	const ctx = await scheduleContext(
		schedules,
		tool,
		home.homeChannel,
		turn.speaker,
		schedules.conversations,
	);
	if (turn.helperHandoff) ctx.helperHandoff = true;
	if (!(ctx.store instanceof PgScheduleStore)) changed();
	const plan = await prepareScheduleSave(ctx, tool, input);
	const schedule = plan.schedule;
	const write = plan.kind === "update" ? plan.change : plan.schedule;
	const script = write.precheckScript;
	const runner = ctx.prechecks?.scriptRunner?.();
	if (!script || !runner?.approvalProvider || !tiers) changed();
	const scope = {
		channel: schedule.channel,
		target: schedule.target,
		tier: schedule.createdTier,
	};
	const calls = judgedScriptCalls(script, {
		toolName: runner.toolName.bind(runner),
		holds,
		context,
	});
	if (!calls.some((c) => c.held)) changed();
	const evidence = [];
	for (const call of calls) {
		turn.signal?.throwIfAborted();
		const { server, tool, name } = call;
		const provider = await runner.approvalProvider({ ...scope }, server, tool);
		if (
			!name.trim() ||
			!provider?.trim() ||
			server.includes("\0") ||
			tool.includes("\0")
		)
			changed();
		const rules = await restrictions(holds, call, context, turn);
		evidence.push({ call, provider, tier: tiers.minTier(name), rules });
	}
	if (
		!isDeepStrictEqual(write.precheckTools, scopedTools(evidence)) ||
		!provenRules(holds) ||
		!isDeepStrictEqual(
			calls,
			judgedScriptCalls(script, {
				toolName: runner.toolName.bind(runner),
				holds,
				context,
			}),
		)
	)
		changed();
	const ids = commonApprovers(evidence.map((e) => e.rules.ids));
	audiences.set(context, { ids });
	sealConditions(context, {
		plan: await planKey(ctx, plan, input),
		policy: digest(evidence),
	});
	const msg = messages();
	const when =
		typeof input.in_minutes === "number"
			? msg.precheckRelative(input.in_minutes)
			: `${describeRecurrence(write.recurrence ?? schedule.recurrence)} (${timeZone()})`;
	const place = isTaskChannel(schedule.channel)
		? msg.scheduleTask(
				await schedules.taskOf?.(schedule.channel, turn.speaker.principalId),
			)
		: `${schedule.channel} / ${schedule.target}`;
	const destination = `${place}${plan.kind === "update" ? ` #${plan.schedule.id}` : ""}`;
	const tools = calls.map(
		(c) =>
			`${c.server}/${c.tool} (${c.name}) — ${c.literal ? `${msg.precheckLiteral} ${JSON.stringify(c.input)}` : msg.precheckComputed}${c.held ? `: ${c.held}` : ""}`,
	);
	return {
		text: [
			msg.precheckStanding(
				when,
				destination,
				schedule.createdByName,
				schedule.createdTier,
			),
			...tools,
		].join("\n"),
		copy: { label: msg.precheckScriptCopy, text: script },
	};
}
