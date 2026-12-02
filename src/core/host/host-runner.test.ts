import { describe, expect, test } from "bun:test";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { HeldActionStore } from "../contract/runtime.ts";
import { silentLogger } from "../kernel/log.ts";
import type { HostEnv, RoundtablePlugin } from "../plugin-api/plugin.ts";
import { runtimePlugin } from "../runtime/runtime-plugin.ts";
import { Roundtable, type RoundtableOptions } from "./host.ts";

const RUNNER = {
	driver: "socket",
	socket: "/run/roundtable-runner/runner.sock",
} as const;

const options = (
	environment: RoundtableOptions["environment"],
): RoundtableOptions => ({ logger: silentLogger(), environment });

/** A plugin that keeps the environment it was set up with. */
function reader(seen: HostEnv[]): RoundtablePlugin {
	return {
		name: "reader",
		setup: ({ env }) => {
			seen.push(env);
			return { events: {} };
		},
	};
}

const held: HeldActionStore = {
	load: async () => undefined,
	save: async () => undefined,
};

/** The runtime plugin over stand-ins, enough for the host to set it up. */
const runtime = () =>
	runtimePlugin(
		{
			owner: {
				id: "1",
				name: "Owner",
				pronouns: { subject: "they", object: "them", possessive: "their" },
			},
			// SAFETY: setting the runtime up reads nothing of the model runtime; a turn would.
			modelRuntime: {} as ModelRuntime,
			agentDir: "/tmp/agent",
			dataDir: "/tmp/data",
			model: { provider: "test", id: "model" },
			thinking: "low",
			judgeThreshold: 0.6,
		},
		async () => held,
	);

describe("the host's runner setting", () => {
	test("reaches the plugins as env.runner with its defaults, and is absent otherwise", async () => {
		const seen: HostEnv[] = [];
		await new Roundtable(options({ runner: RUNNER }), [reader(seen)]).check();
		expect(seen[0]?.runner).toEqual({
			...RUNNER,
			commandTimeoutMs: 120_000,
			maxOutputBytes: 1024 * 1024,
			maxFileBytes: 10 * 1024 * 1024,
			keepDays: 30,
			minTier: "member",
		});
		await new Roundtable(options({}), [reader(seen)]).check();
		expect(seen[1]?.runner).toBeUndefined();
	});

	test("a bad value stops the start before any plugin sets up", async () => {
		const seen: HostEnv[] = [];
		const check = new Roundtable(
			options({ runner: { driver: "socket", socket: "relative.sock" } }),
			[reader(seen)],
		).check();
		await expect(check).rejects.toThrow("config runner.socket");
		expect(seen).toEqual([]);
	});

	test("set without a plugin that provides the runner, the boot stops naming it", async () => {
		await expect(
			new Roundtable(options({ runner: RUNNER }), [runtime()]).check(),
		).rejects.toThrow("No plugin provides the runner");
		await expect(
			new Roundtable(options({}), [runtime()]).check(),
		).resolves.toMatchObject({ plugins: ["runtime"] });
	});

	test("on a chat-only host the agents' selection naming bash is still refused at start", async () => {
		const plugin: RoundtablePlugin = {
			name: "shelly",
			setup: () => ({
				agentSelection: () => ({ tools: ["note_add", "bash"], groups: [] }),
			}),
		};
		await expect(
			new Roundtable(options({ agentTools: "chat-only", runner: RUNNER }), [
				plugin,
			]).check(),
		).rejects.toThrow(/plugin shelly: agentSelection names bash/);
	});
});
