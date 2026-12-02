import { describe, expect, test } from "bun:test";
import { ConfigError } from "../domain/errors.ts";
import { POLL_TOOLS } from "../modules/polls/poll-tools.ts";
import { GENERATE_IMAGE_TOOL } from "../shared/generate-image-tool.ts";
import { type RoundtableConfig, resolveConfig } from "./config.ts";
import { SHARED_TOOL_TIERS } from "./preset.ts";

const minimal: RoundtableConfig = {
	access: { owners: [{ name: "Ada", principal: "ada" }] },
	agentServer: { tools: "chat-only" },
	database: { url: "postgres://localhost/roundtable" },
	dataDir: "/data",
	model: "anthropic/claude-sonnet-5-5",
	agents: [{ name: "kay", displayName: "Kay", prompt: "Kay." }],
};

const runner = {
	driver: "socket",
	socket: "/run/roundtable-runner/runner.sock",
} as const;

const refusal = (config: unknown): string => {
	try {
		resolveConfig(config);
	} catch (error) {
		if (error instanceof ConfigError) return error.message;
		throw error;
	}
	return "";
};

describe('the "shared" preset', () => {
	test("refuses to start without a runner, naming both keys", () => {
		const message = refusal({ ...minimal, preset: "shared" });
		expect(message).toContain("config runner: required");
		expect(message).toContain('preset: "shared"');
	});

	test("refuses a preset it does not know, naming the key", () => {
		expect(refusal({ ...minimal, preset: "solo", runner })).toContain(
			"config preset",
		);
	});

	test("sets imageTool and the tiers of the image and poll tools, and says what it set", () => {
		const resolved = resolveConfig({ ...minimal, preset: "shared", runner });
		expect(resolved.imageTool).toBe("selected");
		expect(resolved.toolTiers).toEqual({
			generate_image: "member",
			poll_create: "member",
			poll_end: "member",
		});
		expect(resolved.preset).toEqual({
			name: "shared",
			set: [
				'imageTool: "selected"',
				'toolTiers.generate_image: "member"',
				'toolTiers.poll_create: "member"',
				'toolTiers.poll_end: "member"',
			],
		});
		expect(resolved.runner?.driver).toBe("socket");
	});

	test("names the image and poll tools by their real names", () => {
		expect(Object.keys(SHARED_TOOL_TIERS).sort()).toEqual(
			[GENERATE_IMAGE_TOOL, ...POLL_TOOLS].sort(),
		);
	});

	test("leaves what the configuration writes itself, and does not list it as set", () => {
		const resolved = resolveConfig({
			...minimal,
			preset: "shared",
			runner,
			imageTool: "every-selection",
			toolTiers: { generate_image: "admin", notify: "member" },
		});
		expect(resolved.imageTool).toBe("every-selection");
		expect(resolved.toolTiers).toEqual({
			generate_image: "admin",
			notify: "member",
			poll_create: "member",
			poll_end: "member",
		});
		expect(resolved.preset?.set).toEqual([
			'toolTiers.poll_create: "member"',
			'toolTiers.poll_end: "member"',
		]);
	});

	test("left out, nothing changes", () => {
		const resolved = resolveConfig({ ...minimal, runner });
		expect(resolved.preset).toBeUndefined();
		expect(resolved.imageTool).toBe("every-selection");
		expect(resolved.toolTiers).toEqual({});
		expect(resolveConfig(minimal)).not.toHaveProperty("preset");
	});
});
