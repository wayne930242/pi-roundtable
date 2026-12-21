import { describe, expect, test } from "bun:test";
import type { ChannelKey } from "../../domain/sessions.ts";
import { runnerShellRule } from "../../runner/runner-holds.ts";
import { yoloApprover } from "../../runtime/extensions/yolo.ts";
import { OWNER_SPEAKER } from "../../testing/owner.ts";
import { Rng, singleQuote } from "./shell-fuzz-rng.ts";
import { shellHoldRule, shellHoldRuleFor } from "./shell-policy.ts";

// Synthetic shell text only. Neither a search nor any other command is run.
const context = { workspace: "/work", scratchDir: "/scratch" };
const secret = "shell.secret-read";
const readers = ["rg", "grep", "egrep", "fgrep"];

function classes(command: string, rule = shellHoldRule) {
	return rule.holdClasses?.("bash", { command }, context);
}

describe("search text is not an input file", () => {
	for (const command of [
		"rg -n -F 'process.env' src",
		"rg -n 'import.meta.env' src",
		"rg -g '!*.env' TODO src",
		"grep -F 'process.env' src/main.ts",
		"egrep -in 'process.env' src/main.ts",
		"fgrep -n 'process.env' src/main.ts",
		"rg -nF -- 'process.env' src",
		"rg --fixed-strings -neprocess.env -e '.env.local' src",
		"rg --regexp=process.env --glob='!*.env' src",
		"rg -g'!*.env' -i TODO --iglob \"!*.env\" src",
		"rg process.env -n -g '!*.env' src",
		"rg --files -g '!*.env' src",
		"rg -f patterns -e process.env src",
		"grep -rinF --exclude='*.env' --exclude-dir .env.local TODO src",
		"grep --regexp 'process.env' -eimport.meta.env -- src/main.ts",
		"grep -e -- -e process.env src",
		"grep -- '-f.env' src",
		"rg process.env src | grep import.meta.env",
	]) {
		test(command, () => {
			expect(classes(command)).toBeUndefined();
			expect(
				shellHoldRule.describe("bash", { command }, context),
			).toBeUndefined();
		});
	}

	test("neutral strings and files stay neutral", () => {
		for (const name of readers)
			expect(
				classes(`${name} -n 'process.config' src/main.ts`),
			).toBeUndefined();
	});

	test("a hold names the file, not the matching search text", () => {
		const rule = shellHoldRuleFor({ secretPaths: ["*.key"] });
		expect(classes("rg -e 'query.key' src", rule)).toBeUndefined();
		const command = "rg -e 'query.key' src/input.key";
		expect(rule.describe("bash", { command }, context)).toContain(
			"reads the secret file src/input.key",
		);
	});
});

describe("search files stay held", () => {
	for (const name of readers) {
		test(`${name}: file operands and pattern files`, () => {
			for (const args of [
				"TODO process.env",
				"-- TODO .env",
				"-n -e TODO process.env",
				"-eTODO -- .env.local",
				"--regexp=TODO src .env",
				"-f .env src",
				"-nf.env.local src",
				"--file .env.local src",
				"--file=.env src",
				"-f patterns process.env",
				"--file=patterns -- process.env",
				"process.env -e TODO src",
				"process.env -f patterns src",
				"-e -f .env",
				"-e TODO -- -e process.env",
				"-f -e process.env",
				"-- TODO -e process.env",
			]) {
				const command = `${name} ${args}`;
				expect([command, classes(command)]).toEqual([command, [secret]]);
			}
		});
	}

	test("options, redirections and sibling commands are still checked", () => {
		for (const command of [
			"rg --files process.env",
			"rg -g '*.env' TODO src",
			"rg --glob=.env TODO src",
			"grep --include='*.env' TODO src",
			"rg -g '!*.env' TODO .env",
			"rg --ignore-file .env TODO src",
			"rg --ignore-file=.env TODO src",
			"grep --exclude-from=.env TODO src",
			"grep --exclude '*.env' TODO .env",
			"grep TODO --exclude process.env",
			"rg TODO < .env",
			"rg -g '!*.env' TODO src < .env.local",
			"rg -e process.env src; cat .env",
			"rg process.env src | grep TODO .env",
			"grep TODO $(cat .env)",
			"rg process.env <(cat .env)",
			"F=.env; rg TODO $F",
			"cat process.env",
			"ag process.env src",
		])
			expect([command, classes(command)]).toEqual([command, [secret]]);
	});

	test("unknown options or argument boundaries keep the original check", () => {
		for (const command of [
			"rg --unknown process.env src",
			"rg -nZ process.env src",
			"grep --reg process.env src",
			"export RIPGREP_CONFIG_PATH=options; rg process.env src",
			"export GREP_OPTIONS='-e TODO'; grep process.env src",
			"rg $opts process.env src",
			'rg "$opts" process.env src',
			'rg "$(flags)" process.env src',
			'rg "\\-e" process.env src',
			"rg process.env $opts",
			"grep $(flags) process.env src",
			"rg `flags` process.env src",
			"rg <(flags) process.env src",
			"rg *.env src",
			"rg -g !*.env TODO src",
			"rg process.env *",
			"rg {-e,-i} process.env src",
			"rg -n\r process.env src",
			"rg process.env &>log -e TODO",
			"grep '>' src process.env",
			"rg dup src process.env",
			"xargs rg process.env",
			"find src -exec rg process.env {} +",
		])
			expect([command, classes(command)]).toEqual([command, [secret]]);
	});
});

test("only literal pattern and filter slots are exempt (seeds 1–256)", () => {
	const rule = shellHoldRuleFor({ secretPaths: ["*.key"] });
	for (let seed = 1; seed <= 256; seed++) {
		const rng = new Rng(seed);
		const name = rng.pick(readers);
		const stem = rng.pick([
			"",
			"résumé",
			"a b",
			"a;b",
			"*",
			"a\tb",
			"src/x",
			"x".repeat(1024),
		]);
		const file = singleQuote(stem + rng.pick([".env", ".key"]));
		const filter = name === "rg" ? "-g !" : "--exclude=";
		const flags = rng.pick(["-n", "-in", "-i -n", ""]);
		const pattern = rng.pick(["", "-- ", "-e ", "-ne", "--regexp="]);
		const head = `${name} ${flags} ${filter}${file} ${pattern}${file}`;
		const paths = ["src/main.ts", "src/lib.ts"];
		const check = (command: string, expected: string[] | undefined) => {
			expect({ seed, command, classes: classes(command, rule) }).toEqual({
				seed,
				command,
				classes: expected,
			});
		};
		check(`${head} ${paths.join(" ")}`, undefined);
		for (let i = 0; i <= paths.length; i++)
			check(`${head} ${paths.toSpliced(i, 0, file).join(" ")}`, [secret]);
		check(`${name} ${flags} -f ${file} src`, [secret]);
	}
});

test("owner yolo needs no card for search text and keeps other decisions", () => {
	const approve = yoloApprover({
		modes: {
			peek: () => ({ yolo: true, longRunning: false }),
			autoApproved: () => undefined,
		},
		autonomy: { yolo: { allow: [], card: [] } },
		channel: "app:agent.guide" as ChannelKey,
		speaker: OWNER_SPEAKER,
	});
	for (const rule of [shellHoldRule, runnerShellRule]) {
		const decision = (command: string) => {
			const ctx = { ...context, runner: true } as const;
			const action = rule.describe("bash", { command }, ctx);
			if (!action) return "no hold";
			const held = rule.holdClasses?.("bash", { command }, ctx);
			const call = {
				tool: "bash",
				input: JSON.stringify({ command }),
				action,
				holdClasses: [...(held ?? [])],
			};
			return approve(call, { speakerOnly: false })?.auto ?? "card";
		};
		const search = "rg -F 'process.env' src";
		expect(decision(search)).toBe("no hold");
		expect(decision(`${search} .env`)).toBe("card");
		expect(decision(`${search}; sudo ls`)).toBe("card");
		expect(decision(`${search}; git push --force`)).toBe("card");
		expect(decision(`${search}; git push`)).toBe("yolo");
	}
});
