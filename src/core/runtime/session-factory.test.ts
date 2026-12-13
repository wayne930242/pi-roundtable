import { describe, expect, test } from "bun:test";
import {
	mkdtempSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureScratchDir } from "../builtin/agent-server.ts";
import { ConfigError } from "../domain/errors.ts";
import type { LinkedSessions } from "../plugin-api/plugin.ts";
import { SHELL_ENV_NAMES, type ShellEnv } from "../shared/child-env.ts";
import type { PiAgentRuntimeOptions } from "./runtime-types.ts";
import { SessionFactory, scratchBash } from "./session-factory.ts";
import { sessionWorkspace } from "./session-shell.ts";
import { toolsForTier, toolTiers } from "./tool-tiers.ts";

/** A factory over the part `personaOf` reads: the plugins' personas. */
function factory(personas: Record<string, string>): SessionFactory {
	// SAFETY: personaOf reads only the linked `persona` lookup.
	const options = {
		sessions: () =>
			({
				piPackages: [],
				persona: (kind: string) => personas[kind],
			}) as unknown as LinkedSessions,
	} as unknown as PiAgentRuntimeOptions;
	return new SessionFactory(options, {
		speaker: () => undefined,
		origin: () => undefined,
		client: () => undefined,
		formatting: () => undefined,
		channelAttachment: () => () => undefined,
		withholdsMemory: () => false,
		runTask: async () => "",
	});
}

describe("the persona of a conversation kind", () => {
	test("a plugin's persona is the prompt of its kind", () => {
		const sessions = factory({ study: "You are a tutor." });
		expect(sessions.personaOf("study")).toBe("You are a tutor.");
	});

	test("the owner's conversations use the persona a plugin contributes for the owner kind", () => {
		expect(factory({ owner: "Be kind." }).personaOf("owner")).toBe("Be kind.");
	});

	test("the owner's conversations start with an empty prompt when no plugin contributes one", () => {
		expect(factory({ study: "You are a tutor." }).personaOf("owner")).toBe("");
	});

	test("a kind nobody wrote a persona for is refused, never given the owner's", () => {
		const sessions = factory({ study: "You are a tutor." });
		const error = (() => {
			try {
				return sessions.personaOf("quiz");
			} catch (e) {
				return e;
			}
		})();
		expect(error).toBeInstanceOf(ConfigError);
		expect((error as Error).message).toContain(
			'no persona is registered for the conversation kind "quiz"',
		);
		expect((error as Error).message).toContain("personas");
	});
});

describe("the tools of a selection", () => {
	test("a tool's name before 0.9, such as notify_owner, selects the tool by its new name", () => {
		// SAFETY: toolsFor reads only the linked plan.
		const options = {
			sessions: () =>
				({
					piPackages: [],
					plan: { tools: [], mcp: [] },
				}) as unknown as LinkedSessions,
		} as unknown as PiAgentRuntimeOptions;
		const tools = new SessionFactory(options, {
			speaker: () => undefined,
			origin: () => undefined,
			client: () => undefined,
			formatting: () => undefined,
			channelAttachment: () => () => undefined,
			withholdsMemory: () => false,
			runTask: async () => "",
		}).toolsFor({
			tools: ["memory_add", "notify_owner", "notify"],
			groups: [],
		});
		expect(tools.filter((tool) => tool.startsWith("notify"))).toEqual([
			"notify",
		]);
		expect(tools).toContain("memory_add");
	});
});

describe("the tools of a task and of startup, by their names before 0.9 too", () => {
	// SAFETY: these read only the linked plan and the plugins' required tools.
	const factoryOf = (
		requiredTools: string[],
		imageTool?: "selected",
		agentTools?: "chat-only",
	) =>
		new SessionFactory(
			{
				imageTool,
				agentTools,
				sessions: () =>
					({
						piPackages: [],
						plan: { tools: [], mcp: [] },
						requiredTools,
					}) as unknown as LinkedSessions,
			} as unknown as PiAgentRuntimeOptions,
			{
				speaker: () => undefined,
				origin: () => undefined,
				client: () => undefined,
				formatting: () => undefined,
				channelAttachment: () => () => undefined,
				withholdsMemory: () => false,
				runTask: async () => "",
			},
		);

	test("general owner and task selections only request attach_file with a workspace", () => {
		const selection = { tools: ["read_attachment"], groups: [] };
		const host = factoryOf([], "selected");
		const chat = factoryOf([], "selected", "chat-only");
		for (const sessions of [host, chat]) {
			expect(sessions.toolsFor(selection)).not.toContain("attach_file");
			expect(sessions.toolsFor(selection)).toContain("read_attachment");
			expect(sessions.taskTools(selection, [])).not.toContain("attach_file");
			expect(sessions.taskTools(selection, [], true)).toContain("attach_file");
			expect(sessions.toolsFor(selection, true)).toContain("attach_file");
		}
		const agentTools = (sessions: SessionFactory) => {
			const { workspace } = sessionWorkspace(
				"/work",
				{
					workDir: "/work",
					skills: () => [],
					modelOf: () => ({ model: "test", thinking: "off" }),
					turnChannel: (scope) => scope.session,
				},
				sessions.chatOnly,
			);
			return sessions.toolsFor(selection, false, !!workspace);
		};
		expect(agentTools(host)).toContain("attach_file");
		expect(agentTools(chat)).not.toContain("attach_file");
		expect(
			host.toolsFor({ tools: ["attach_file", "typo"], groups: [] }),
		).toEqual(expect.arrayContaining(["attach_file", "typo"]));
	});

	test("image selection is opt-in only in selected mode and still requires the speaker tier", () => {
		const selection = { tools: [], groups: [] };
		expect(factoryOf([]).toolsFor(selection)).toContain("generate_image");
		const sessions = factoryOf([], "selected");
		expect(sessions.toolsFor(selection)).not.toContain("generate_image");
		const names = sessions.toolsFor({
			...selection,
			tools: ["generate_image"],
		});
		expect(toolsForTier(names, "owner", toolTiers())).toContain(
			"generate_image",
		);
		expect(toolsForTier(names, "member", toolTiers())).not.toContain(
			"generate_image",
		);
	});

	test("a task excluding notify_owner excludes notify, and never asks", () => {
		const tools = factoryOf([]).taskTools(
			{ tools: ["memory_add", "notify"], groups: [] },
			["notify_owner"],
		);
		expect(tools).toContain("memory_add");
		expect(tools).not.toContain("notify");
		expect(tools).not.toContain("ask_user");
	});

	test("a plugin requiring notify_owner at startup requires notify", () => {
		const expected = factoryOf(["notify_owner", "memory_add"]).requiredTools();
		expect(expected).toContain("notify");
		expect(expected).not.toContain("notify_owner");
		expect(expected).toContain("memory_add");
	});
});

describe("the agents' scratch dir", () => {
	/** What the agents' bash prints for `command`, one line per entry, with `scratch` as its TMPDIR. */
	async function runInScratchBash(command: string, shellEnv?: ShellEnv) {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "scratch-bash-")));
		try {
			const scratch = ensureScratchDir(join(root, "roundtable-scratch"));
			expect(statSync(scratch).mode & 0o777).toBe(0o700);
			const bash = scratchBash(root, scratch, shellEnv);
			expect(bash.name).toBe("bash");
			// SAFETY: the bash tool reads no context.
			const result = await bash.execute(
				"call",
				{ command },
				undefined,
				undefined,
				undefined as never,
			);
			const text = result.content
				.map((part) => ("text" in part ? part.text : ""))
				.join("");
			return { scratch, lines: text.split("\n") };
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}

	test("the agents' bash gets the whitelist, shellEnv's names and values, and no host secret", async () => {
		const saved = { ...process.env };
		Object.assign(process.env, {
			FAKE_TOKEN: "fake-token-value",
			FAKE_DATABASE_URL: "postgres://u:p@h/db",
			OPTED_IN: "yes",
			LC_TIME: "C",
		});
		try {
			const { lines } = await runInScratchBash("env | cut -d= -f1", {
				pass: ["OPTED_IN"],
				set: { FIXED: "1" },
			});
			const names = lines.filter(Boolean);
			expect(names).toContain("PATH");
			expect(names).toContain("TMPDIR");
			expect(names).toContain("LC_TIME");
			expect(names).toContain("OPTED_IN");
			expect(names).toContain("FIXED");
			expect(names).not.toContain("FAKE_TOKEN");
			expect(names).not.toContain("FAKE_DATABASE_URL");
			const allowed = new Set([
				...SHELL_ENV_NAMES,
				"OPTED_IN",
				"FIXED",
				// bash sets these itself.
				"PWD",
				"SHLVL",
				"_",
				"OLDPWD",
			]);
			expect(
				names.filter((n) => !allowed.has(n) && !n.startsWith("LC_")),
			).toEqual([]);
		} finally {
			for (const name of Object.keys(process.env))
				if (!(name in saved)) delete process.env[name];
			Object.assign(process.env, saved);
		}
	});

	test("the agents' bash runs with TMPDIR at the scratch dir, and mktemp -p $TMPDIR lands there", async () => {
		const { scratch, lines } = await runInScratchBash(
			'echo $TMPDIR; mktemp -p "$TMPDIR"',
		);
		expect(lines[0]).toBe(scratch);
		expect(lines[1]).toStartWith(`${scratch}/`);
	});

	// macOS's BSD mktemp prefers the user temp dir to TMPDIR, so only GNU mktemp is held to this.
	test.skipIf(process.platform === "darwin")(
		"a bare mktemp writes into the scratch dir",
		async () => {
			const { scratch, lines } = await runInScratchBash("mktemp");
			expect(lines[0]).toStartWith(`${scratch}/`);
		},
	);

	test("a symlink in the scratch dir's place is refused", () => {
		const root = mkdtempSync(join(tmpdir(), "scratch-link-"));
		try {
			symlinkSync(root, join(root, "link"));
			expect(() => ensureScratchDir(join(root, "link"))).toThrow(ConfigError);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
