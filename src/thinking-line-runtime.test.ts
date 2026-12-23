import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxText,
	fauxThinking,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { defineTool } from "./core/plugin-api/define.ts";
import {
	ANN,
	call,
	dirs,
	isolationHost,
	privateTo,
	STORE,
} from "./fixtures/memory-isolation.ts";

// Whether a turn's thinking is posted with its reply, end to end over the real Pi runtime: it may
// restate what the turn read of one person's, so where others read along it is left out.

afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const diary = (whose?: string) =>
	defineTool({
		name: "diary_read",
		description: "Read the diary.",
		parameters: Type.Object({}),
		minTier: "member",
		private: true,
		run: (_args, turn) => {
			if (whose) turn.keepPrivate(whose);
			return "Dear diary";
		},
	});

const steps: Record<string, () => FauxResponseStep> = {
	"a memory result": () => call("memory_search", { query: "doctor" }),
	"a private tool's result": () => call("diary_read", {}),
	"a public result only": () => call("deploy", { site: "x" }),
};
const annsOwn = { conversation: privateTo("ann") };

describe("the thinking posted with the reply", () => {
	for (const [where, held, whose, kept] of [
		["shared", "a memory result", undefined, false],
		["shared", "a private tool's result", undefined, false],
		["shared", "a public result only", undefined, true],
		["private", "a memory result", undefined, true],
		["private", "a private tool's result", undefined, true],
		// Its person reads the conversation, and the data is someone else's.
		["private", "a private tool's result", "owner", false],
	] as const)
		test(`is ${kept ? "kept" : "left out"} in a ${where} conversation when the turn held ${held}${whose ? ` of ${whose}'s` : ""}`, async () => {
			const step = steps[held];
			if (!step) throw new Error(`no step for ${held}`);
			const host = await isolationHost(
				STORE(),
				[
					step(),
					fauxAssistantMessage([
						fauxThinking("It says so."),
						fauxText("Done."),
					]),
				],
				{ tools: [diary(whose)] },
			);
			try {
				const result = await host.run(
					ANN,
					"fake:room",
					where === "private" ? annsOwn : {},
				);
				expect(result).toMatchObject({ ok: true, text: "Done." });
				expect(result.ok && result.thinking).toBe(
					kept ? "It says so." : undefined,
				);
			} finally {
				await host.stop();
			}
		});
});
