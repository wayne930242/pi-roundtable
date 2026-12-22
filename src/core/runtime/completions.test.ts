import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AgentRunError, ConfigError } from "../domain/errors.ts";
import { completions } from "./completions.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

type Responses = Parameters<
	ReturnType<typeof createFauxCore>["setResponses"]
>[0];

async function service(responses: Responses) {
	const dir = mkdtempSync(join(tmpdir(), "completions-"));
	dirs.push(dir);
	const core = createFauxCore({ provider: "faux", models: [{ id: "one" }] });
	core.setResponses(responses);
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	modelRuntime.registerProvider("faux", {
		api: core.api,
		apiKey: "test",
		baseUrl: "http://faux.invalid",
		streamSimple: core.streamSimple,
		models: [
			{
				id: "one",
				name: "One",
				reasoning: true,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100_000,
				maxTokens: 1_000,
			},
		],
	});
	return completions(modelRuntime);
}

const request = (signal = new AbortController().signal) => ({
	system: "You check texts.",
	text: "Is this right?",
	model: "faux/one",
	signal,
});

test("the model reads the two given texts and nothing else, with no tool", async () => {
	const seen: unknown[] = [];
	const { complete } = await service([
		(context, options) => {
			seen.push(
				context.messages.map(({ role, content, ...rest }) => [
					role,
					content,
					Object.keys(rest),
				]),
				"tools" in context,
				options?.reasoning,
				options?.sessionId,
			);
			return fauxAssistantMessage("  yes\n");
		},
	]);
	expect(await complete({ ...request(), thinking: "low" })).toBe("  yes\n");
	expect(seen).toEqual([
		[
			["system", "You check texts.", ["timestamp"]],
			["user", "Is this right?", ["timestamp"]],
		],
		false,
		"low",
		undefined,
	]);
});

test("a failed or empty answer and an unknown model reject", async () => {
	const { complete } = await service([
		fauxAssistantMessage("half", {
			stopReason: "error",
			errorMessage: "overloaded",
		}),
		fauxAssistantMessage(" \n"),
	]);
	await expect(complete(request())).rejects.toThrow("overloaded");
	await expect(complete(request())).rejects.toThrow(AgentRunError);
	await expect(complete({ ...request(), model: "faux/none" })).rejects.toThrow(
		ConfigError,
	);
});

test("aborting ends the call at once, even when the provider goes on", async () => {
	const stuck = Promise.withResolvers<never>();
	const { complete } = await service([() => stuck.promise]);
	const controller = new AbortController();
	const answer = complete(request(controller.signal));
	controller.abort(new Error("closed"));
	await expect(answer).rejects.toThrow("closed");
	await expect(complete(request(controller.signal))).rejects.toThrow("closed");
});
