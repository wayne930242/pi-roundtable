import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { AgentError } from "../domain/errors.ts";
import type { PrivateSeal } from "../domain/private-tools.ts";
import { decodeJsonArguments } from "../shared/json-arguments.ts";
import { toolError, toolText } from "../shared/tool-result.ts";

export type ToolInput = Record<string, unknown>;

/** A tool whose result is text for the model. */
export interface TextToolDef<Name extends string = string> {
	name: Name;
	label: string;
	description: string;
	parameters: TSchema;
	/** For a tool that dispatches to both private and ordinary handlers. */
	seal?(input: ToolInput): PrivateSeal | undefined;
	run(input: ToolInput, signal?: AbortSignal): Promise<string> | string;
}

/**
 * Registers text tools. A list or object the model sent as JSON text is decoded first. A thrown
 * `refusal` becomes an error result the model reads; any other error fails the call.
 */
export function textToolsExtension(
	defs: readonly TextToolDef[],
	refusal: abstract new (...args: never[]) => Error,
): ExtensionFactory {
	return (pi) => {
		for (const def of defs) {
			pi.registerTool({
				name: def.name,
				label: def.label,
				description: def.description,
				parameters: def.parameters,
				prepareArguments: (args) =>
					decodeJsonArguments(def.parameters, args) as ToolInput,
				execute: async (_toolCallId, params, signal) => {
					const seal = def.seal?.(params as ToolInput);
					try {
						const result = toolText(await def.run(params as ToolInput, signal));
						return seal ? { ...result, details: seal } : result;
					} catch (error) {
						if (!(error instanceof refusal)) throw error;
						const result = toolError(error.message);
						return seal ? { ...result, details: seal } : result;
					}
				},
			});
		}
	};
}

/** A string argument, or undefined when absent. */
export function optionalString(input: ToolInput, key: string) {
	const value = input[key];
	return typeof value === "string" ? value : undefined;
}

/** A string argument that is not blank; throws AgentError otherwise. */
export function requiredString(input: ToolInput, key: string): string {
	const value = optionalString(input, key);
	if (!value?.trim()) throw new AgentError(`${key} is required.`);
	return value;
}

/** The strings of an array argument, or undefined when it is not an array. */
export function stringList(input: ToolInput, key: string) {
	const value = input[key];
	return Array.isArray(value)
		? value.filter((v): v is string => typeof v === "string")
		: undefined;
}
