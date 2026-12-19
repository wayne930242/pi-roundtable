import { beforeAll, describe, expect, test } from "bun:test";
import type { Speaker } from "../identity/speakers.ts";
import type { ApprovalOptions, Prompts } from "../interactions/prompts.ts";
import { shellHoldRuleFor } from "../modules/host-shell/shell-policy.ts";
import type { ToolTurn } from "../plugin-api/define.ts";
import { holdChain } from "../plugin-api/holds.ts";
import { ConfirmationGate } from "../runtime/extensions/confirmation-gate.ts";
import { toolsForTier, toolTiers } from "../runtime/tool-tiers.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import { useTestLocale } from "../testing/locale.ts";
import { OWNER_SPEAKER, TEST_OWNER } from "../testing/owner.ts";
import { runnerHoldContext, runnerShellRule } from "./runner-holds.ts";
import { runnerPromptExtension, runnerPromptLine } from "./runner-prompt.ts";
import { runnerBinding, runnerGate } from "./runner-session.ts";
import { runnerTiers } from "./runner-tiers.ts";
import { runnerSettings } from "./settings.ts";

useTestLocale();
beforeAll(() => useTestLocale());

const binding = runnerBinding(
	{
		settings: runnerSettings({ driver: "docker", image: "runner" }),
		port: () => new FakeRunner(),
	},
	"discord:room",
);
const WS = binding.workspace;
const context = runnerHoldContext(binding);

const SAM: Speaker = {
	id: "p_sam",
	name: "Sam",
	tier: "member",
	principalId: "p_sam",
};

describe("the runner-shell hold rule", () => {
	test("judges only the calls of a session the runner serves", () => {
		const host = { workspace: "/srv/work", scratchDir: "/tmp/scratch" };
		expect(
			runnerShellRule.describe("bash", { command: "rm -rf /" }, host),
		).toBeUndefined();
		expect(
			runnerShellRule.holdClasses?.("bash", { command: "sudo ls" }, host),
		).toBe(undefined);
	});

	test("holds what the shell rule holds, with the runner's workspace as the scratch root, placed in the runner", () => {
		expect(
			runnerShellRule.describe("bash", { command: "rm -rf /data" }, context),
		).toBe("run the shell command `rm -rf /data` in the runner (rm)");
		expect(
			runnerShellRule.describe(
				"bash",
				{ command: `rm -rf ${WS}/build` },
				context,
			),
		).toBeUndefined();
		expect(
			runnerShellRule.describe("write", { path: `${WS}/a.txt` }, context),
		).toBeUndefined();
		expect(runnerShellRule.describe("write", { path: "/etc/x" }, context)).toBe(
			"write the file /etc/x in the runner",
		);
		// The host's own rule judges the same call the same way, on the host.
		expect(
			shellHoldRuleFor().describe("bash", { command: "rm -rf /data" }, context),
		).toContain("on the host");
	});

	test("reports the shell rule's classes under its own name", () => {
		expect(
			runnerShellRule.holdClasses?.(
				"bash",
				{ command: "sudo ls; rm -rf /x" },
				context,
			),
		).toEqual(["runner-shell.privilege", "runner-shell.rm"]);
		const chain = holdChain([runnerShellRule]);
		expect(chain.classesOf?.("bash", { command: "sudo ls" }, context)).toEqual([
			"runner-shell.privilege",
		]);
	});

	test("makes a held command's card the speaker's alone, at the runner's member tier", async () => {
		const tiers = runnerGate(binding, toolTiers());
		const gate = new ConfirmationGate(
			holdChain([runnerShellRule]),
			TEST_OWNER,
			undefined,
			tiers.context,
			tiers.tiers,
		);
		gate.beginTurn("s", false, undefined, SAM, false);
		const asked: { tier: unknown; options: ApprovalOptions | undefined }[] = [];
		const prompts: Prompts = {
			confirm: async (_title, _message, _signal, tier, _wait, _d, options) => {
				asked.push({ tier, options });
				options?.approvedBy?.({
					principalId: SAM.principalId,
					speakerId: SAM.id,
					name: SAM.name,
				});
				return "approved";
			},
			ask: async () => undefined,
		};
		const turn = { speaker: SAM } as unknown as ToolTurn;
		const decision = await gate.decide(
			"bash",
			{ command: "rm -rf /data" },
			{ prompts, asker: "helper" },
			{ toolTurn: () => turn },
		);
		expect(asked).toHaveLength(1);
		expect(asked[0]?.options?.speakerOnly).toBe(true);
		expect(asked[0]?.tier).toBe("member");
		expect(decision.reason).toBeUndefined();
		expect(decision.approvedBy?.principalId).toBe(SAM.principalId);
	});

	test("an owner's held command keeps the card every owner may answer, as a host shell hold does", async () => {
		const context = runnerGate(binding, toolTiers()).context;
		const input = { command: "rm -rf /data" };
		const as = (speaker: Speaker | undefined) =>
			runnerShellRule.describeInTurn?.("bash", input, context, {
				speaker,
			} as unknown as ToolTurn);
		expect(await as(OWNER_SPEAKER)).toEqual({
			text: runnerShellRule.describe("bash", input, context) as string,
		});
		expect(await as(SAM)).toMatchObject({ approval: "speaker" });
		expect(await as(undefined)).toMatchObject({ approval: "speaker" });
	});
});

describe("the runner's tiers", () => {
	test("give the four tools runner.minTier and leave every other tool as the host's tiers say", () => {
		const base = toolTiers({ bash: "owner", note_add: "admin" });
		const tiers = runnerTiers(base, "member");
		const names = [
			"bash",
			"read",
			"edit",
			"write",
			"note_add",
			"generate_image",
		];
		expect(toolsForTier(names, "member", tiers)).toEqual([
			"bash",
			"read",
			"edit",
			"write",
		]);
		expect(toolsForTier(names, "admin", tiers)).toContain("note_add");
		expect(runnerTiers(base, "admin").allows("member", "bash")).toBe(false);
		expect(base.allows("member", "bash")).toBe(false);
	});
});

describe("the runner's prompt line", () => {
	async function prompted(tools: readonly string[]) {
		const handlers: ((event: unknown) => void)[] = [];
		await runnerPromptExtension(
			binding,
			() => tools,
		)({
			on: (_name: string, handler: (event: unknown) => void) =>
				handlers.push(handler),
		} as never);
		const options = { cwd: "/srv/data/work", appendSystemPrompt: "Persona." };
		for (const handler of handlers) handler({ systemPromptOptions: options });
		return options;
	}

	test("puts the prompt's working directory in the runner, and says where the tools run when they are offered", async () => {
		const offered = await prompted(["bash", "attach_file"]);
		expect(offered.cwd).toBe(WS);
		expect(offered.appendSystemPrompt).toBe(
			`Persona.\n\n${runnerPromptLine(binding)}`,
		);
		expect(runnerPromptLine(binding)).toContain("no network");
		expect(runnerPromptLine(binding)).toContain("120 seconds");
		expect(runnerPromptLine(binding)).toContain("30 days");
		const without = await prompted(["attach_file"]);
		expect(without.cwd).toBe(WS);
		expect(without.appendSystemPrompt).toBe("Persona.");
	});
});
