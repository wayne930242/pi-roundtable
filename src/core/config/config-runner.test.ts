import { describe, expect, test } from "bun:test";
import { ConfigError } from "../domain/errors.ts";
import { type RoundtableConfig, resolveConfig } from "./config.ts";

const minimal: RoundtableConfig = {
	owner: { id: "100000000000000001", name: "Ada" },
	discord: {
		token: "token",
		guild: "900000000000000001",
		entryChannel: "900000000000000002",
	},
	database: { url: "postgres://localhost/roundtable" },
	dataDir: "/data",
	model: "anthropic/claude-sonnet-5-5",
	http: { publicUrl: "https://bot.example.com" },
};

const refused = (runner: unknown): string => {
	try {
		resolveConfig({ ...minimal, runner });
	} catch (error) {
		if (error instanceof ConfigError) return error.message;
		throw error;
	}
	return "";
};

describe("the runner setting", () => {
	test("is absent unless configured, so every tool runs as before", () => {
		expect(resolveConfig(minimal).runner).toBeUndefined();
	});

	test("fills in the limits, the retention and the tier its tools need", () => {
		expect(
			resolveConfig({
				...minimal,
				runner: { driver: "docker", image: "pi-roundtable-runner" },
			}).runner,
		).toEqual({
			driver: "docker",
			image: "pi-roundtable-runner",
			commandTimeoutMs: 120_000,
			maxOutputBytes: 1024 * 1024,
			maxFileBytes: 10 * 1024 * 1024,
			keepDays: 30,
			minTier: "member",
		});
		expect(
			resolveConfig({
				...minimal,
				runner: {
					driver: "socket",
					socket: "/run/roundtable-runner/runner.sock",
					commandTimeoutMs: 300_000,
					keepDays: 7,
					minTier: "admin",
				},
			}).runner,
		).toMatchObject({
			commandTimeoutMs: 300_000,
			keepDays: 7,
			minTier: "admin",
		});
	});

	test("refuses a driver it does not know, a relative socket and an image that reads as an option, naming the key", () => {
		expect(refused({ driver: "ssh" })).toContain(
			'config runner.driver: expected "docker" or "socket", got "ssh"',
		);
		expect(refused({ driver: "socket", socket: "runner.sock" })).toContain(
			"config runner.socket: expected an absolute path",
		);
		expect(refused({ driver: "docker", image: "--privileged" })).toContain(
			"config runner.image: expected an image name",
		);
		expect(refused({ driver: "docker" })).toContain(
			"config runner.image: required",
		);
		expect(
			refused({ driver: "docker", image: "r", commandTimeoutMs: 1_000_000 }),
		).toContain(
			"config runner.commandTimeoutMs: expected an integer from 1000 to 900000",
		);
		expect(refused({ driver: "socket", socket: "/s", image: "r" })).toContain(
			"config runner.image: unknown key",
		);
		expect(refused("docker")).toContain("config runner: expected");
	});
});
