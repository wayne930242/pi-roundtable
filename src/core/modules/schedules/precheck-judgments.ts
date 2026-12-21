import { messages } from "../../i18n/index.ts";
import type { HoldCheck, HoldContext } from "../../plugin-api/holds.ts";
import { readPrecheckScript } from "./precheck-script.ts";

/**
 * An MCP tool a schedule's precheck script may call, as approved when the script was saved. The
 * runner lets the script call nothing else.
 */
export interface PrecheckTool {
	server: string;
	tool: string;
	/** What the host's hold rules said a call of it would do; set, the owner approved it on saving the script. */
	held?: string;
	/** Per-call fingerprints made by the host on save. Older name-only records carry no input approval. */
	scope?: string[];
}

/**
 * The tools a script calls, each with what the host's hold rules say a call of it would do. A call
 * whose arguments are computed is judged by an empty input, or by a rule that says it may hold it.
 */
export function precheckScriptTools(
	script: unknown,
	options: {
		toolName: (server: string, tool: string) => string;
		holds: HoldCheck;
		context?: HoldContext;
	},
): PrecheckTool[] {
	return toolsOf(judgedScriptCalls(script, options));
}

export function toolsOf(calls: readonly JudgedScriptCall[]): PrecheckTool[] {
	const tools = new Map<string, PrecheckTool>();
	for (const call of calls) {
		const key = `${call.server}\u0000${call.tool}`;
		const known = tools.get(key);
		if (!known)
			tools.set(key, {
				server: call.server,
				tool: call.tool,
				...(call.held ? { held: call.held } : {}),
			});
		else if (call.held && !known.held) known.held = call.held;
	}
	return [...tools.values()];
}

/** A call in a precheck script, judged: the name its rules know it by, its input, and what they say it would do. */
export interface JudgedScriptCall {
	server: string;
	tool: string;
	name: string;
	/** The arguments written out in the script; empty when it computes them. */
	input: Record<string, unknown>;
	/** Whether the script writes its arguments out, so `input` is what the call will be made with. */
	literal: boolean;
	held?: string;
}

/** Each call of the script, judged by the host's hold rules, one entry per call. */
export function judgedScriptCalls(
	script: unknown,
	options: {
		toolName: (server: string, tool: string) => string;
		holds: HoldCheck;
		context?: HoldContext;
	},
): JudgedScriptCall[] {
	const context = options.context ?? {};
	return readPrecheckScript(script).calls.map((call) => {
		const name = options.toolName(call.server, call.tool);
		const input = call.args ?? {};
		let held = options.holds(name, input, context);
		if (!call.args && held === undefined) {
			const rule = options.holds.mayHold?.(name);
			if (rule !== undefined) held = messages().precheckToolMayHold(name, rule);
		}
		return {
			server: call.server,
			tool: call.tool,
			name,
			input,
			literal: call.args !== undefined,
			...(held ? { held } : {}),
		};
	});
}
