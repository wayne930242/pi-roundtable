import { expect, test } from "bun:test";
import type { ChannelKey } from "../../domain/sessions.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import { holdChain } from "../../plugin-api/holds.ts";
import { runnerShellRule } from "../../runner/runner-holds.ts";
import { ConfirmationGate } from "../../runtime/extensions/confirmation-gate.ts";
import { yoloApprover } from "../../runtime/extensions/yolo.ts";
import { OWNER_SPEAKER, TEST_OWNER } from "../../testing/owner.ts";
import { Rng, singleQuote } from "./shell-fuzz-rng.ts";
import {
	shellHoldRule,
	shellHoldRuleFor,
	simpleCommands,
} from "./shell-policy.ts";

// These strings reach only the classifier and approval gate, never a shell.
const context = { workspace: "/work", scratchDir: "/scratch" };
const secret = "shell.secret-read";
const write = "shell.write";
const disk = "shell.disk";

function classes(command: string, rule = shellHoldRule) {
	return rule.holdClasses?.("bash", { command }, context);
}

for (const command of ["head <> fixture.env", "head 0<>fixture.env"]) {
	test(command, () => {
		expect(classes(command)).toEqual([secret]);
		expect(shellHoldRule.describe("bash", { command }, context)).toContain(
			"reads the secret file fixture.env",
		);
	});
}

test("a protected target outside the workspace keeps both classes", () => {
	expect(classes("head <> /tmp/fixture.env")).toEqual([write, secret]);
});

test("configured paths and exclusions apply to the specific redirect", () => {
	const rule = shellHoldRuleFor({ secretPaths: ["*.key", "!public.key"] });
	expect(classes("read line 3<> 'a b.key'", rule)).toEqual([secret]);
	expect(classes("read line <> public.key", rule)).toBeUndefined();
	expect(classes("read line <> public.key > other.key", rule)).toBeUndefined();
	expect(classes("read line <> public.key 3<> other.key", rule)).toEqual([
		secret,
	]);
	expect(classes("head <> /dev/sdb")).toEqual([disk]);
	expect(classes("head <> /dev/fixture.env")).toEqual([disk, secret]);
});

test("nested commands, sibling effects and later script checks survive", () => {
	expect(
		classes("printf '%s' \"$(head <> fixture.env)\"; head <> /dev/sdb"),
	).toEqual([secret, disk]);
	expect(classes("head 0<>fixture.env > /tmp/log")).toEqual([secret, write]);
	expect(classes("head <> script; bash script")).toEqual(["shell.unreadable"]);
	expect(classes("<> fixture.txt rg 'process.env' src")).toBeUndefined();
	expect(classes("rg 'process.env' src <> fixture.env")).toEqual([secret]);
});

test("only real read/write redirects add an input, not output or literal text", () => {
	for (const command of [
		"head <> fixture.txt",
		"head <> .env.example",
		"head > fixture.env",
		"head >> fixture.env",
		"printf '%s' '<>' fixture.env",
		'printf "%s" "<>" /dev/sdb',
		"printf '%s' \\<\\> fixture.env",
		"rg '<>' process.env.example",
		"rg -e '<>' -e 'process.env' src",
	])
		expect([command, classes(command)]).toEqual([command, undefined]);
	expect(classes("rg '<>' fixture.env")).toEqual([secret]);
	expect(classes("printf ok > /tmp/fixture.env")).toEqual([write]);
	expect(simpleCommands("head 0<>fixture.env")).toEqual([
		["head", ">", "fixture.env"],
	]);
});

test("<> retains the union of output and input classes (seeds 1–256)", () => {
	const rule = shellHoldRuleFor({ secretPaths: ["*.key"] });
	for (let seed = 1; seed <= 256; seed++) {
		const rng = new Rng(seed);
		const dir = rng.pick(["", "./", "/tmp/", "/dev/", "/scratch/"]);
		const name = rng.pick([
			"",
			"a b",
			"a'b",
			"a;b",
			"résumé",
			"x".repeat(1024),
		]);
		const path = singleQuote(dir + name + rng.pick([".env", ".key", ".txt"]));
		const fd = rng.pick(["", "0", "3", "{fd}"]);
		const gap = rng.pick(["", " ", "\t"]);
		const at = rng.int(3);
		const check = (op: string) => {
			const words = ["read", "line"];
			words.splice(at, 0, `${fd}${op}${gap}${path}`);
			return classes(words.join(" "), rule) ?? [];
		};
		expect({ seed, actual: check("<>") }).toEqual({
			seed,
			actual: [...new Set([...check(">"), ...check("<")])],
		});
	}
});

for (const rule of [shellHoldRule, runnerShellRule]) {
	test(`${rule.name}: owner yolo asks for protected inputs and devices, not ordinary output`, async () => {
		const speaker = OWNER_SPEAKER;
		const approve = yoloApprover({
			modes: {
				peek: () => ({ yolo: true, longRunning: false }),
				autoApproved: () => undefined,
			},
			autonomy: { yolo: { allow: [], card: [] } },
			channel: "app:agent.guide" as ChannelKey,
			speaker,
		});
		const decision = async (command: string) => {
			const gate = new ConfirmationGate(
				holdChain([rule]),
				TEST_OWNER,
				undefined,
				{
					...context,
					...(rule === runnerShellRule ? { runner: true as const } : {}),
				},
			);
			gate.beginTurn("s", false, undefined, speaker, false, approve);
			let asked = false;
			const result = await gate.decide(
				"bash",
				{ command },
				{
					asker: "guide",
					prompts: {
						confirm: async () => {
							asked = true;
							return "declined";
						},
						ask: async () => undefined,
					},
				},
				{ toolTurn: () => ({ speaker }) as unknown as ToolTurn },
			);
			return asked ? "card" : (result.approvedBy?.auto ?? "free");
		};
		expect(await decision("head <> /dev/sdb")).toBe("card");
		expect(await decision("head <> .env.example")).toBe("free");
		expect(await decision("printf ok > /tmp/fixture.env")).toBe("yolo");
		expect(await decision("head <> /tmp/fixture.env")).toBe("card");
		expect(await decision("head 0<>fixture.env")).toBe("card");
	});
}
