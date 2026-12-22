import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError } from "../domain/errors.ts";
import { silentLogger } from "../kernel/log.ts";
import type { PluginContext, RoundtablePlugin } from "../plugin-api/plugin.ts";
import { COMPLETIONS, RUNTIME } from "../plugin-api/services.ts";
import { describeDb, testDatabaseUrl } from "../testing/database.ts";
import { fauxModel } from "../testing/prompt-capture-model.ts";
import { hasWebAccess } from "../testing/test-host.ts";
import { defineRoundtable } from "./define-roundtable.ts";
import { Roundtable } from "./host.ts";

/**
 * A Pi package that brings a model, registered as the published ones do: as the extension loads,
 * by the first copy of it in the process only, so a later copy never takes a running one's place.
 */
const PACKAGE = `
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";

const ACTIVE = Symbol.for("package-models:active");
const core = createFauxCore({ provider: "packaged", models: [{ id: "one" }] });
core.setResponses(Array.from({ length: 8 }, () => (context) =>
	fauxAssistantMessage("read: " + context.messages.at(-1).content)));

export default function (pi) {
	const loads = (globalThis.packageModelLoads ??= []);
	loads.push(globalThis[ACTIVE] ? "again" : "first");
	pi.on("before_agent_start", () => { loads.push("a turn"); });
	if (globalThis[ACTIVE]) return;
	globalThis[ACTIVE] = core.streamSimple;
	pi.registerProvider("packaged", {
		api: core.api,
		apiKey: "not-used",
		baseUrl: "packaged",
		streamSimple: core.streamSimple,
		models: [{
			id: "one",
			name: "One",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 100_000,
			maxTokens: 1_000,
		}],
	});
}
`;

(hasWebAccess() ? describeDb : describe.skip)(
	"the models that a Pi package brings",
	() => {
		test("answer COMPLETIONS as soon as the host runs, before any conversation, and go on when sessions load the package again", async () => {
			const dataDir = mkdtempSync(join(tmpdir(), "package-models-"));
			const packaged = join(dataDir, "packaged");
			mkdirSync(packaged);
			writeFileSync(
				join(packaged, "package.json"),
				JSON.stringify({
					name: "packaged",
					type: "module",
					pi: { extensions: ["./index.ts"] },
				}),
			);
			writeFileSync(join(packaged, "index.ts"), PACKAGE);
			const loads: string[] = [];
			Object.assign(globalThis, { packageModelLoads: loads });
			const seen: { context?: PluginContext } = {};
			const asks: string[] = [];
			const complete = (text: string, model = "packaged/one") => {
				if (!seen.context) throw new Error("the probe was not set up");
				return seen.context.services.get(COMPLETIONS).complete({
					system: "Read.",
					text,
					model,
					signal: AbortSignal.timeout(5_000),
				});
			};
			const probe: RoundtablePlugin = {
				name: "probe",
				setup: (given) => {
					seen.context = given;
					return {
						piPackages: ["pi-self-compact", packaged],
						// The first that may ask: nothing served starts before the services do.
						services: [
							{
								name: "probe",
								start: async () => void asks.push(await complete("at start")),
							},
						],
					};
				},
			};
			const { modelRuntime } = await fauxModel(dataDir);
			const defined = await defineRoundtable(
				{
					owner: { id: "100000000000000001", name: "Ada" },
					database: { url: testDatabaseUrl },
					dataDir,
					model: "faux/faux-1",
					plugins: [probe],
				},
				{ logger: silentLogger(), modelRuntime },
			);
			const host = new Roundtable(defined.options, defined.plugins);
			try {
				await host.run();
				expect(asks).toEqual(["read: at start"]);
				expect(await complete("a note")).toBe("read: a note");
				expect(loads).toEqual(["first"]);
				const kept = join(dataDir, "sessions");
				expect(existsSync(kept) ? readdirSync(kept) : []).toEqual([]);
				await expect(complete("a note", "packaged/two")).rejects.toThrow(
					ConfigError,
				);

				// What the runtime builds next loads the package anew; the model stays the one it was.
				await seen.context?.services.get(RUNTIME).preflight?.();
				expect(loads).toEqual(["first", "again"]);
				expect(await complete("a note later")).toBe("read: a note later");
			} finally {
				await host.shutdown("test");
				rmSync(dataDir, { recursive: true, force: true });
			}
		}, 30_000);
	},
);
