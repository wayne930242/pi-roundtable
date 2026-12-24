import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AssistantMessage,
	createFauxCore,
	fauxAssistantMessage,
	type Message,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AgentRunError, ConfigError } from "../domain/errors.ts";
import type { CompletionImage } from "../plugin-api/completions.ts";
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
	const core = createFauxCore({
		provider: "faux",
		models: [{ id: "one" }, { id: "eyes" }],
	});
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
		models: (
			[
				["one", ["text"]],
				["eyes", ["text", "image"]],
			] as const
		).map(([id, input]) => ({
			id,
			name: id,
			reasoning: true,
			input: [...input],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 100_000,
			maxTokens: 1_000,
		})),
	});
	return { ...completions(modelRuntime), modelRuntime, state: core.state };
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

const PNG = Uint8Array.from([
	0x89,
	0x50,
	0x4e,
	0x47,
	0x0d,
	0x0a,
	0x1a,
	0x0a,
	...Array.from({ length: 90 }, (_, i) => (i * 37) % 251),
]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const png: CompletionImage = { mimeType: "image/png", data: PNG };
const jpeg: CompletionImage = { mimeType: "image/jpeg", data: JPEG };
const base64 = (data: Uint8Array) => Buffer.from(data).toString("base64");
const user = (messages: readonly Message[]) =>
	messages.find(({ role }) => role === "user")?.content;

test("a model that takes pictures reads the text and both pictures, and the answer says so", async () => {
	const seen: unknown[] = [];
	const { complete } = await service([
		(context) => {
			seen.push(user(context.messages));
			return fauxAssistantMessage("two");
		},
	]);
	// A view into a larger buffer: only its own bytes go.
	const view = new Uint8Array([9, 9, ...JPEG, 9]).subarray(2, 2 + JPEG.length);
	expect(
		await complete({
			...request(),
			model: "faux/eyes",
			images: [png, { ...jpeg, data: view }],
		}),
	).toEqual({ text: "two", sawImages: true });
	expect(seen).toEqual([
		[
			{ type: "text", text: "Is this right?" },
			{ type: "image", mimeType: "image/png", data: base64(PNG) },
			{ type: "image", mimeType: "image/jpeg", data: base64(JPEG) },
		],
	]);
});

test("a model without picture input reads the text alone, and the answer says so", async () => {
	const seen: unknown[] = [];
	const { complete } = await service([
		(context) => {
			seen.push(user(context.messages));
			return fauxAssistantMessage("blind");
		},
	]);
	expect(await complete({ ...request(), images: [png] })).toEqual({
		text: "blind",
		sawImages: false,
	});
	expect(seen).toEqual(["Is this right?"]);
});

test("the answer speaks for the model that answered, not for the one that was asked", async () => {
	const answeredBy = (responseModel: string): AssistantMessage => ({
		...fauxAssistantMessage("ok"),
		responseModel,
	});
	const { complete, modelRuntime } = await service([
		answeredBy("one"),
		answeredBy("eyes-2026-10-01"),
		fauxAssistantMessage("routed"),
		fauxAssistantMessage("routed"),
	]);
	const ask = async (model: string) => {
		const answer = await complete({ ...request(), model, images: [png] });
		return typeof answer === "string" ? answer : answer.sawImages;
	};
	// The provider's own fallback answered: one without pictures, then an unlisted name of the same model.
	expect(await ask("faux/eyes")).toBe(false);
	expect(await ask("faux/eyes")).toBe(true);
	// A model that only routes says it takes pictures, whatever it routes to.
	let to = "one";
	modelRuntime.registerVirtualModel({
		provider: "faux",
		id: "router",
		name: "Router",
		route: () => {
			const model = modelRuntime.getModel("faux", to);
			if (!model) throw new Error("no such model");
			return { model, thinkingLevel: "off" };
		},
	});
	expect(await ask("faux/router")).toBe(false);
	to = "eyes";
	expect(await ask("faux/router")).toBe(true);
});

test("pictures outside the limits are refused before any model is called", async () => {
	const { complete, state } = await service([fauxAssistantMessage("no")]);
	const big = (bytes: number): CompletionImage => {
		const data = new Uint8Array(bytes);
		data.set(PNG);
		return { mimeType: "image/png", data };
	};
	const MB = 1024 * 1024;
	const refused: [CompletionImage[], RegExp][] = [
		[[png, png, png], /at most 2 pictures/],
		[[big(MB), big(MB + 1)], /at most 2 MiB/],
		[[jpeg, { ...jpeg, mimeType: "image/png" }], /picture 2 .*image\/png/],
		[[{ ...png, mimeType: "image/jpeg" }], /picture 1 .*image\/jpeg/],
		[[{ ...png, data: new Uint8Array() }], /picture 1/],
		[
			[{ mimeType: "image/gif" as "image/png", data: PNG }],
			/picture 1 .*PNG or JPEG/,
		],
	];
	for (const model of ["faux/eyes", "faux/one"])
		for (const [images, why] of refused) {
			const answer = complete({ ...request(), model, images });
			await expect(answer).rejects.toThrow(RangeError);
			await expect(answer).rejects.toThrow(why);
		}
	expect(state.callCount).toBe(0);
	expect(
		await complete({
			...request(),
			model: "faux/eyes",
			images: [big(MB), big(MB)],
		}),
	).toEqual({ text: "no", sawImages: true });
});

test("no error carries a picture's bytes, whatever the provider quotes", async () => {
	const sent = base64(PNG);
	const quoted = `400 req_0123456789abcdef0123: {"url":"data:image/png;base64,${sent}"} near ${sent.slice(20, 60)}cut`;
	const { complete } = await service([
		fauxAssistantMessage("", { stopReason: "error", errorMessage: quoted }),
		() => {
			throw new Error(quoted.replaceAll("/", "\\/"));
		},
	]);
	for (let i = 0; i < 2; i++) {
		const error = await complete({
			...request(),
			model: "faux/eyes",
			images: [png],
		}).then(
			() => undefined,
			(reason: unknown) => reason,
		);
		expect(error).toBeInstanceOf(AgentRunError);
		const told = Bun.inspect(error).replaceAll("\\", "");
		expect(told).toContain("req_0123456789abcdef0123");
		for (let at = 0; at + 16 <= sent.length; at += 4)
			expect(told).not.toContain(sent.slice(at, at + 16));
	}
});
