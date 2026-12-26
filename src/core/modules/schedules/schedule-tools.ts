import type { BackgroundTarget } from "../../contract/channels.ts";
import type { ChannelKey } from "../../domain/conversation.ts";
import { ScheduleError } from "../../domain/errors.ts";
import { messages } from "../../i18n/index.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import { type Tier, tierAtLeast } from "../../identity/speakers.ts";
import { timeZone, zonedStamp } from "../../kernel/time.ts";
import type { HoldCheck } from "../../plugin-api/holds.ts";
import type { ScheduleStore } from "../../plugin-api/services.ts";
import { takeConditions } from "../../runtime/extensions/exact-conditions.ts";
import type { ScheduleToolName } from "../../shared/schedule-tools.ts";
import { precheckCatalog } from "./precheck-catalog.ts";
import type { PrecheckTool } from "./precheck-judgments.ts";
import { precheckScript } from "./precheck-scope.ts";
import type { PrecheckRegistry } from "./prechecks.ts";
import {
	describeRecurrence,
	nextRun,
	parseRecurrence,
	type Recurrence,
	type RecurrenceInput,
} from "./recurrence.ts";
import { planKey } from "./schedule-plan.ts";
import {
	changesTurnText,
	type NewSchedule,
	PgScheduleStore,
	type Schedule,
	type ScheduleChange,
} from "./schedule-store.ts";
import { timeLimitInput, timeLimitText } from "./time-limit.ts";

const TITLE_CHARS = 80;
const LIST_PROMPT_PREVIEW = 200;
const DAY_MS = 86_400_000;

export interface ScheduleToolContext {
	helperHandoff?: true;
	/**
	 * The schedules; `all` and `createWithin` are needed only where the target counts each person's
	 * (`perPrincipal`).
	 */
	store: Pick<
		ScheduleStore,
		"create" | "get" | "forChannel" | "update" | "remove"
	> &
		Partial<Pick<ScheduleStore, "all" | "createWithin">>;
	channel: ChannelKey;
	/**
	 * Every conversation whose schedules the asker lists, changes, and cancels, `channel` among
	 * them: an agent's own across all its conversations. Without it, `channel` alone. A new
	 * schedule is always made in `channel`.
	 */
	channels?: readonly ChannelKey[];
	/** Whose schedules these are; its `schedules` limits apply, and without them nothing is scheduled. */
	target: BackgroundTarget;
	/**
	 * Who asked: their principal, recorded as a created schedule's creator, the name it lists, and
	 * the tier its runs ask for; a scheduled run speaks for its creator. The host's own turns,
	 * whose principal is the system's, create none.
	 */
	author: { principalId: string; id: string; name: string; tier: Tier };
	now: Date;
	/**
	 * Whose the conversation is: in a `private` one the asker lists, reads, changes, and cancels
	 * only their own schedules; in a `shared` one, the default, every schedule of the channel.
	 */
	visibility?: "private" | "shared";
	/**
	 * The principal a schedule's creator id stands for, such as the primary owner for 0.8's
	 * `remote-mcp`; without it, or when it knows none, the id is the principal's.
	 */
	principalOf?: (createdById: string) => Promise<string | undefined>;
	/**
	 * The host's prechecks a schedule may name, and the runner of the scripts it may carry instead;
	 * without them, none can be attached.
	 */
	prechecks?: Pick<PrecheckRegistry, "get" | "list"> &
		Partial<Pick<PrecheckRegistry, "scriptRunner">>;
	/**
	 * The host's hold rules, which mark the tools a saved script calls that the owner approved.
	 * The approval itself is the confirmation gate's, over this very call.
	 */
	holds?: () => HoldCheck;
}

/** The limits of the context's target; a target without them may not schedule. */
function limitsOf(
	ctx: ScheduleToolContext,
): NonNullable<BackgroundTarget["schedules"]> {
	const { schedules } = ctx.target;
	if (!schedules)
		throw new ScheduleError(
			`schedules are not available for ${ctx.target.name} conversations`,
		);
	return schedules;
}

type Input = Record<string, unknown> & RecurrenceInput;

function text(input: Input, name: string, max: number): string {
	const value = input[name];
	if (typeof value !== "string" || !value.trim())
		throw new ScheduleError(`${name} is required`);
	if (value.length > max)
		throw new ScheduleError(
			`${name} is ${value.length} characters; keep it within ${max}`,
		);
	return value.trim();
}

function id(input: Input): number {
	const value = input.id;
	if (typeof value !== "number" || !Number.isInteger(value))
		throw new ScheduleError("id is required; schedule_list shows the ids");
	return value;
}

/** A registered precheck's name; an unknown one is refused with the names there are. */
function precheckName(ctx: ScheduleToolContext, value: unknown): string {
	const names = (ctx.prechecks?.list() ?? []).map((p) => p.name);
	if (typeof value !== "string" || !value.trim())
		throw new ScheduleError(
			`precheck must be the name of a registered precheck${names.length ? `: ${names.join(", ")}` : "; this host registers none"}`,
		);
	const name = value.trim();
	if (!ctx.prechecks?.get(name))
		throw new ScheduleError(
			names.length
				? `there is no precheck "${name}"; the registered ones are ${names.join(", ")}`
				: `there is no precheck "${name}"; this host registers none`,
		);
	return name;
}

/** The tools a script may call, the owner's approvals marked. */
function toolsText(tools: readonly PrecheckTool[] | undefined): string {
	if (!tools)
		return "not recorded; saved before tools were, so it must be saved again if it calls a held tool";
	if (tools.length === 0) return "none";
	return tools
		.map(
			(t) =>
				`${t.server}/${t.tool}${t.held ? ` (approved by the owner: ${t.held})` : ""}`,
		)
		.join(", ");
}

function hasTiming(input: Input): boolean {
	return [
		"in_minutes",
		"at",
		"time",
		"every_days",
		"start_date",
		"weekdays",
	].some((name) => input[name] !== undefined);
}

/** The recurrence and its first run, refusing a past or too distant one-time run. */
function timing(ctx: ScheduleToolContext, input: Input): [Recurrence, Date] {
	const recurrence = parseRecurrence(input, ctx.now);
	const next = nextRun(recurrence, ctx.now);
	if (!next)
		throw new ScheduleError(
			`that time has already passed; it is ${zonedStamp(ctx.now)} in ${messages().zoneName(timeZone())} now`,
		);
	const { aheadDays } = limitsOf(ctx);
	if (next.getTime() - ctx.now.getTime() > aheadDays * DAY_MS)
		throw new ScheduleError(`the first run must be within ${aheadDays} days`);
	return [recurrence, next];
}

function line(schedule: Schedule, where?: ChannelKey): string {
	const prompt =
		schedule.prompt.length > LIST_PROMPT_PREVIEW
			? `${schedule.prompt.slice(0, LIST_PROMPT_PREVIEW)}…`
			: schedule.prompt;
	const precheck = schedule.precheck
		? `; precheck ${schedule.precheck}`
		: schedule.precheckScript
			? `; precheck script (${schedule.precheckScript.length} characters; tools: ${toolsText(schedule.precheckTools)})`
			: "";
	const limit = timeLimitText(schedule.timeLimitMinutes);
	const last = schedule.lastRun
		? `; last run ${zonedStamp(schedule.lastRun)} (${schedule.lastStatus ?? "?"})`
		: "";
	const fires = where ? `; fires in ${where}` : "";
	return `- #${schedule.id} ${schedule.title}: ${describeRecurrence(schedule.recurrence)}, ${schedule.paused ? "paused" : `next ${zonedStamp(schedule.nextRun)}`}${fires}; set by ${schedule.createdByName}${precheck}${limit}${last}\n  ${prompt.replace(/\n/g, " ")}`;
}

/** The principal who created a schedule. */
async function creatorOf(
	ctx: ScheduleToolContext,
	schedule: Schedule,
): Promise<string> {
	return (
		(await ctx.principalOf?.(schedule.createdById)) ?? schedule.createdById
	);
}

/** Whether the asker sees a schedule of the channel: in a private conversation only their own. */
async function visible(
	ctx: ScheduleToolContext,
	schedule: Schedule,
): Promise<boolean> {
	return (
		ctx.visibility !== "private" ||
		(await creatorOf(ctx, schedule)) === ctx.author.principalId
	);
}

/** The conversations whose schedules the asker reaches. */
const scopeOf = (ctx: ScheduleToolContext): readonly ChannelKey[] =>
	ctx.channels ?? [ctx.channel];

async function own(ctx: ScheduleToolContext, input: Input): Promise<Schedule> {
	const schedule = await ctx.store.get(id(input));
	if (
		!schedule ||
		!scopeOf(ctx).includes(schedule.channel) ||
		!(await visible(ctx, schedule))
	)
		throw new ScheduleError(
			`this channel has no schedule #${String(input.id)}`,
		);
	return schedule;
}

/**
 * The creator ids that stand for the asker among the target's schedules, for a target that counts
 * each person's (`perPrincipal`): their principal's and any older id read as theirs, such as 0.8's
 * `remote-mcp` for the primary owner. Undefined for a target that counts per conversation only.
 */
async function perPrincipalCreators(
	ctx: ScheduleToolContext,
): Promise<string[] | undefined> {
	const { perPrincipal } = limitsOf(ctx);
	if (perPrincipal === undefined) return undefined;
	if (!ctx.store.all || !ctx.store.createWithin)
		throw new ScheduleError(
			`${ctx.target.name} schedules are counted per person, and this host's schedule store cannot count them`,
		);
	const creators = new Set([ctx.author.principalId]);
	for (const schedule of await ctx.store.all())
		if (
			schedule.target === ctx.target.name &&
			!creators.has(schedule.createdById) &&
			(await creatorOf(ctx, schedule)) === ctx.author.principalId
		)
			creators.add(schedule.createdById);
	return [...creators];
}

/**
 * Stores a new schedule, within the target's limit of one person's across all their conversations
 * where it has one: counted and stored under a lock on the person, so creates at once stay within it.
 */
async function created(
	ctx: ScheduleToolContext,
	schedule: NewSchedule,
	creators: string[] | undefined,
): Promise<Schedule> {
	const { perPrincipal } = limitsOf(ctx);
	if (!creators || perPrincipal === undefined || !ctx.store.createWithin)
		return ctx.store.create(schedule);
	const outcome = await ctx.store.createWithin(schedule, {
		creators,
		max: perPrincipal,
	});
	if ("reached" in outcome)
		throw new ScheduleError(
			`you already have ${outcome.reached} schedules, the most one person may have here; cancel one first`,
		);
	return outcome.created;
}

/** A schedule runs at its creator's tier, so someone of a lower tier may not rewrite it. */
function changeable(ctx: ScheduleToolContext, schedule: Schedule): Schedule {
	if (!tierAtLeast(ctx.author.tier, schedule.createdTier))
		throw new ScheduleError(
			`schedule #${schedule.id} was set by a higher tier; only that tier or above can change it`,
		);
	return schedule;
}

/**
 * The host's own turns, such as a logged error's or an outside webhook's report, read text no one
 * vouches for, so they leave no schedule behind them that runs later as someone's: they may only
 * list schedules.
 */
function notTheHost(ctx: ScheduleToolContext, refusal: string): void {
	if (ctx.author.principalId === SYSTEM_PRINCIPAL)
		throw new ScheduleError(
			`the host's own turns, such as a report's, ${refusal}`,
		);
}

export type SchedulePlan =
	| { kind: "create"; schedule: NewSchedule; creators?: string[] }
	| { kind: "update"; schedule: Schedule; change: ScheduleChange };

/** Resolve the same effective write for disclosure and execution, without saving anything. */
export async function prepareScheduleSave(
	ctx: ScheduleToolContext,
	name: "schedule_create" | "schedule_update",
	input: Input,
): Promise<SchedulePlan> {
	const limits = limitsOf(ctx);
	if (name === "schedule_create") {
		notTheHost(ctx, "set up no schedules; ask the owner to set it up");
		const title = text(input, "title", TITLE_CHARS);
		const prompt = text(input, "prompt", limits.promptChars);
		const [recurrence, next] = timing(ctx, input);
		const given = (name: string) =>
			input[name] !== undefined && input[name] !== null;
		if (given("precheck") && given("precheck_script"))
			throw new ScheduleError("give precheck or precheck_script, not both");
		const precheck = given("precheck")
			? precheckName(ctx, input.precheck)
			: undefined;
		const script = given("precheck_script")
			? await precheckScript(ctx, input.precheck_script, {
					channel: ctx.channel,
					target: ctx.target.name,
					tier: ctx.author.tier,
				})
			: undefined;
		const timeLimitMinutes =
			timeLimitInput(input.time_limit_minutes) ?? undefined;
		const existing = await ctx.store.forChannel(ctx.channel);
		if (existing.length >= limits.perChannel)
			throw new ScheduleError(
				`this channel already has ${existing.length} schedules, the most it may have; cancel one first`,
			);
		return {
			kind: "create",
			creators: await perPrincipalCreators(ctx),
			schedule: {
				channel: ctx.channel,
				target: ctx.target.name,
				title,
				prompt,
				...(ctx.helperHandoff && { helperHandoff: true }),
				recurrence,
				nextRun: next,
				createdById: ctx.author.principalId,
				createdByName: ctx.author.name,
				createdTier: ctx.author.tier,
				...(precheck ? { precheck } : {}),
				...(timeLimitMinutes ? { timeLimitMinutes } : {}),
				...(script
					? { precheckScript: script.script, precheckTools: script.tools }
					: {}),
			},
		};
	}
	notTheHost(ctx, "change no schedules; ask the owner to change it");
	const schedule = changeable(ctx, await own(ctx, input));
	const change: Parameters<ScheduleToolContext["store"]["update"]>[2] = {};
	if (input.paused !== undefined) {
		if (typeof input.paused !== "boolean")
			throw new ScheduleError("paused must be true or false");
		change.paused = input.paused;
	}
	if (input.title !== undefined)
		change.title = text(input, "title", TITLE_CHARS);
	if (input.prompt !== undefined)
		change.prompt = text(input, "prompt", limits.promptChars);
	if (hasTiming(input)) {
		const [recurrence, next] = timing(ctx, input);
		change.recurrence = recurrence;
		change.nextRun = next;
	}
	// null removes one; a name must be registered, and a script replaces a name and back.
	if (
		input.precheck !== undefined &&
		input.precheck !== null &&
		input.precheck_script !== undefined &&
		input.precheck_script !== null
	)
		throw new ScheduleError("give precheck or precheck_script, not both");
	if (input.precheck !== undefined)
		change.precheck =
			input.precheck === null ? null : precheckName(ctx, input.precheck);
	if (input.precheck_script === null) change.precheckScript = null;
	else if (input.precheck_script !== undefined) {
		const script = await precheckScript(ctx, input.precheck_script, {
			channel: schedule.channel,
			target: schedule.target,
			tier: schedule.createdTier,
		});
		change.precheckScript = script.script;
		change.precheckTools = script.tools;
	}
	const timeLimit = timeLimitInput(input.time_limit_minutes);
	if (timeLimit !== undefined) change.timeLimitMinutes = timeLimit;
	if (change.precheck) change.precheckScript = null;
	if (change.precheckScript) change.precheck = null;
	if (ctx.helperHandoff && changesTurnText(change)) change.helperHandoff = true;
	if (change.prompt && ctx.author.tier !== "owner" && schedule.helperHandoff)
		change.helperHandoff = true;
	if (Object.keys(change).length === 0)
		throw new ScheduleError(
			"give a title, prompt, timing, precheck, precheck_script, paused, or time_limit_minutes to change",
		);
	return { kind: "update", schedule, change };
}

/** Runs one schedule tool against the channel's schedules and returns the answer for the model. */
export async function callScheduleTool(
	ctx: ScheduleToolContext,
	name: ScheduleToolName,
	rawInput: Record<string, unknown>,
): Promise<string> {
	const input = rawInput as Input;
	limitsOf(ctx);
	switch (name) {
		case "schedule_list": {
			if (input.id !== undefined) {
				const schedule = await own(ctx, input);
				const script = schedule.precheckScript
					? `\n\nPrecheck script:\n${schedule.precheckScript}`
					: "";
				return `${line(schedule).split("\n")[0]}\n\nPrompt:\n${schedule.prompt}${script}`;
			}
			const all: Schedule[] = [];
			for (const channel of scopeOf(ctx))
				for (const schedule of await ctx.store.forChannel(channel))
					if (await visible(ctx, schedule)) all.push(schedule);
			// Across several conversations each line says where it fires.
			const across = scopeOf(ctx).length > 1;
			if (across) all.sort((a, b) => a.nextRun.getTime() - b.nextRun.getTime());
			const listed =
				all.length === 0
					? across
						? "You have no schedules in any of your conversations."
						: "This channel has no schedules."
					: `It is ${zonedStamp(ctx.now)} in ${messages().zoneName(timeZone())}.\n${all.map((s) => line(s, across ? s.channel : undefined)).join("\n")}`;
			return `${listed}${await precheckCatalog(ctx)}`;
		}
		case "schedule_create":
		case "schedule_update": {
			const guard = takeConditions(input);
			const plan = await prepareScheduleSave(ctx, name, input);
			const { store } = ctx;
			let updated: Schedule | undefined;
			if (guard) {
				if (
					!(store instanceof PgScheduleStore) ||
					guard.plan !== (await planKey(ctx, plan, input))
				)
					throw new ScheduleError("the approved schedule changed");
				updated = await store.conditional(plan, limitsOf(ctx), guard.verify);
			} else
				updated =
					plan.kind === "create"
						? await created(ctx, plan.schedule, plan.creators)
						: await store.update(
								plan.schedule.channel,
								plan.schedule.id,
								plan.change,
							);
			if (!updated)
				throw new ScheduleError(`schedule #${String(input.id)} is gone`);
			// A store of the host's own may know no pause and pass the word over.
			const paused = plan.kind === "update" ? plan.change.paused : undefined;
			if (paused !== undefined && paused !== !!updated.paused)
				throw new ScheduleError(
					`this host's schedule store does not ${paused ? "pause" : "resume"} schedules: #${updated.id} "${updated.title}" ${paused ? "still runs" : "is still paused"}. Anything else you asked to change is saved`,
				);
			const checked = updated.precheck
				? `; precheck ${updated.precheck} runs first`
				: updated.precheckScript
					? "; its precheck script runs first"
					: "";
			if (plan.kind === "create")
				return `Scheduled #${updated.id} "${updated.title}": ${describeRecurrence(updated.recurrence)}, first run ${zonedStamp(updated.nextRun)} ${messages().zoneTime(timeZone())}${checked}${timeLimitText(updated.timeLimitMinutes)}.`;
			if (updated.paused)
				return `Updated #${updated.id} "${updated.title}": ${describeRecurrence(updated.recurrence)}, paused.`;
			return `Updated #${updated.id} "${updated.title}": ${describeRecurrence(updated.recurrence)}, next run ${zonedStamp(updated.nextRun)}${checked}${timeLimitText(updated.timeLimitMinutes)}.`;
		}
		case "schedule_cancel": {
			notTheHost(ctx, "cancel no schedules; ask the owner to cancel it");
			const schedule = changeable(ctx, await own(ctx, input));
			await ctx.store.remove(schedule.id, schedule.channel);
			return `Cancelled #${schedule.id} "${schedule.title}".`;
		}
		default:
			throw new ScheduleError("unknown schedule tool");
	}
}

export { scheduledTurnText } from "./scheduled-turn-text.ts";
