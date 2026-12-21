import { ScheduleError } from "../../domain/errors.ts";
import type { HoldCheck } from "../../plugin-api/holds.ts";
import { canonicalJson } from "../../runtime/extensions/held-calls.ts";
import {
	type JudgedScriptCall,
	judgedScriptCalls,
	type PrecheckTool,
	toolsOf,
} from "./precheck-judgments.ts";
import type {
	PrecheckScope,
	PrecheckScriptContext,
	PrecheckScriptRunner,
} from "./prechecks.ts";
import { digest } from "./schedule-plan.ts";
import type { Schedule } from "./schedule-store.ts";
import type { ScheduleToolContext } from "./schedule-tools.ts";

/** Keep argument alternatives separate, even for several calls of the same tool. No
 * second copy of the arguments or provider is needed in the schedule or its status. */
function fingerprint(
	server: string,
	tool: string,
	name: string,
	provider: string | undefined,
	input: Record<string, unknown> | undefined,
	held: boolean,
) {
	if (
		!name.trim() ||
		server.includes("\0") ||
		tool.includes("\0") ||
		(provider !== undefined && !provider.trim())
	)
		throw new ScheduleError("the precheck tool scope could not be verified");
	return digest([
		"call-v1",
		server,
		tool,
		name,
		provider,
		input === undefined ? null : canonicalJson(input),
		held,
	]);
}

export function scopedTools(
	evidence: readonly { call: JudgedScriptCall; provider?: string }[],
): PrecheckTool[] {
	const tools = toolsOf(evidence.map((e) => e.call));
	for (const { call, provider } of evidence) {
		const { server, tool, name, input, literal, held } = call;
		const entry = tools.find((t) => t.server === server && t.tool === tool);
		if (!entry)
			throw new ScheduleError("the precheck tool could not be recorded");
		entry.scope ??= [];
		entry.scope.push(
			fingerprint(
				server,
				tool,
				name,
				provider,
				literal ? input : undefined,
				!!held,
			),
		);
	}
	return tools;
}

/** Both ordinary and managed saves go through this plan. Managed saves additionally
 * compare the resulting plan against the disclosure and require a known provider. */
export async function precheckScript(
	ctx: ScheduleToolContext,
	value: unknown,
	scope: PrecheckScope,
) {
	const runner = ctx.prechecks?.scriptRunner?.();
	if (!runner) {
		const names = (ctx.prechecks?.list() ?? []).map((p) => p.name);
		throw new ScheduleError(
			`this host runs no precheck scripts; ${names.length ? `attach a registered precheck instead: ${names.join(", ")}` : "it registers no prechecks either"}`,
		);
	}
	const calls = judgedScriptCalls(value, {
		toolName: runner.toolName.bind(runner),
		holds: ctx.holds?.() ?? (() => undefined),
	});
	const evidence = [];
	for (const call of calls) {
		const provider = await runner.approvalProvider?.(
			{ ...scope },
			call.server,
			call.tool,
		);
		evidence.push({ call, provider });
	}
	return {
		script: typeof value === "string" ? value : "",
		tools: scopedTools(evidence),
	};
}

/** Neither old format proves a held input. A legacy script can only narrow what the
 * live rules leave unheld, and a recorded list further restricts those calls by name. */
export function legacyScope(schedule: Schedule) {
	return !schedule.precheckTools?.some((t) => t.scope !== undefined);
}

export function firingTools(
	schedule: Schedule,
	runner: PrecheckScriptRunner,
	holds?: () => HoldCheck,
) {
	const recorded = schedule.precheckTools;
	if (!legacyScope(schedule) || !holds) return recorded;
	const calls = judgedScriptCalls(schedule.precheckScript, {
		toolName: runner.toolName.bind(runner),
		holds: holds(),
	});
	if (!recorded && calls.some((c) => c.held)) return;
	const unheld = scopedTools(
		calls.filter((c) => !c.held).map((call) => ({ call })),
	);
	if (!recorded) return unheld;
	return recorded.map((entry) => {
		if (entry.held !== undefined) return entry;
		return (
			unheld.find((t) => t.server === entry.server && t.tool === entry.tool) ??
			entry
		);
	});
}

export function firingScope(options: {
	tools: readonly PrecheckTool[];
	legacy: boolean;
	runner: PrecheckScriptRunner;
	holds?: () => HoldCheck;
	current: () => Promise<boolean>;
	signal: AbortSignal;
	deny: () => void;
	denied: () => boolean;
}): NonNullable<PrecheckScriptContext["scope"]> {
	const { tools, runner, deny, denied, signal, current, holds, legacy } =
		options;
	return {
		deny,
		async allow(server, tool, input, provider) {
			try {
				const saved = tools.find(
					(t) => t.server === server && t.tool === tool,
				)?.scope;
				if (
					!denied() &&
					!signal.aborted &&
					Array.isArray(saved) &&
					(await current())
				) {
					const name = runner.toolName(server, tool);
					const held =
						holds?.()(name, structuredClone(input), {}) !== undefined;
					const matches = (
						args: Record<string, unknown> | undefined,
						approved: boolean,
					) =>
						saved.includes(
							fingerprint(
								server,
								tool,
								name,
								legacy ? undefined : provider,
								args,
								approved,
							),
						);
					// Computed values are not blanket permission for a held action. Only
					// an exact approved literal can release one, never a sibling's grant.
					const fixed =
						matches(input, true) || (holds && !held && matches(input, false));
					const computed =
						!held &&
						holds &&
						(matches(undefined, false) || matches(undefined, true));
					if (!denied() && !signal.aborted && (fixed || computed)) return true;
				}
			} catch {
				// Missing evidence and policy failures have the same private outcome.
			}
			deny();
			return false;
		},
	};
}
