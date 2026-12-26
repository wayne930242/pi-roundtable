import { afterEach, expect, test } from "bun:test";
import {
	fx,
	identity,
	useTeamFixture,
} from "./core/agents/agent-team-fixture.ts";
import {
	asCoordinator,
	inTurn,
	scopeOf,
} from "./core/agents/helper-test-kit.ts";
import { describeDb } from "./core/testing/database.ts";
import { OWNER_SPEAKER } from "./core/testing/owner.ts";
import { registeredTools, toolNamed } from "./core/testing/run-tool.ts";
import type { HelperJob, HelperKind } from "./index.ts";
import { testPlugin } from "./testing.ts";

const jobs: HelperJob[] = [];
const desk: HelperKind = {
	name: "desk",
	displayName: "Desk",
	about: "Check a document.",
	guide: "Give the document id in on.",
	admits: ({ speaker }) => speaker.tier === "owner",
	async start(job) {
		jobs.push(job);
		return {
			report: Promise.resolve({ ok: true, text: "Checked." }),
			async stop() {},
		};
	},
};
const preset = {
	name: "desk",
	displayName: "Old",
	prompt: "Read.",
	skills: [],
};
let linked: () => readonly HelperKind[] = () => [desk];
// Public host tests share this database. A second fake Discord would reuse their globally unique channel ids.
const options = { local: true, helperKinds: () => linked() };

test("a plugin can contribute just a helper kind; names are checked and unique", async () => {
	const plugin = (helperKinds: HelperKind[]) =>
		testPlugin({ name: "checker", setup: () => ({ helperKinds }) });
	const harness = await plugin([desk]);
	await harness.stop();
	await expect(plugin([desk, desk])).rejects.toThrow(/helper kind/);
	await expect(plugin([{ ...desk, name: "Bad!" }])).rejects.toThrow(
		/helper kind/,
	);
});

describeDb("built-in helpers", () => {
	useTeamFixture(options);
	afterEach(() => {
		jobs.length = 0;
		linked = () => [desk];
	});
	test("list built-ins first; qualify a shadowed preset and keep it usable", async () => {
		await fx.store.presets.set("coordinator", preset);
		const list = await asCoordinator((scope) =>
			fx.team.helperPreset(scope, { kind: "list" }),
		);
		expect(list).toStartWith(
			'desk [built in]: "Desk": Check a document.\ncoordinator/desk: "Old"',
		);
		const detail = await asCoordinator((scope) =>
			fx.team.helperPreset(scope, { kind: "list", name: "coordinator/desk" }),
		);
		expect(detail).toStartWith('Preset "coordinator/desk"\n');
		await expect(
			asCoordinator((scope) =>
				fx.team.helperPreset(scope, { kind: "list", name: "missing" }),
			),
		).rejects.toThrow("Your presets: coordinator/desk.");
		await expect(fx.team.savePreset("coordinator", preset)).rejects.toThrow(
			/built in/,
		);
		await expect(
			asCoordinator((scope) =>
				fx.team.helperPreset(scope, { kind: "set", preset }),
			),
		).rejects.toThrow(/built in/);
		await expect(
			asCoordinator((scope) =>
				fx.team.helperPreset(scope, { kind: "delete", name: "desk" }),
			),
		).rejects.toThrow(/built in/);
		await asCoordinator((scope) =>
			fx.team.helperCreate(scope, {
				preset: "coordinator/desk",
				task: "Read.",
			}),
		);
		expect(fx.team.helpersOf("coordinator")[0]?.displayName).toBe("Old");
		expect(jobs).toHaveLength(0);
	});

	test("the owner catalog contains no functions; an unadmitted turn sees no guide or dispatch", async () => {
		expect(fx.team.builtInHelpers()).toEqual([
			{ name: desk.name, displayName: desk.displayName, about: desk.about },
		]);
		const member = {
			...OWNER_SPEAKER,
			principalId: "reader",
			tier: "member" as const,
		};
		expect(
			await inTurn(
				"infra",
				(scope) => fx.team.helperPreset(scope, { kind: "list" }),
				member,
			),
		).not.toContain("desk");
		await expect(
			inTurn(
				"infra",
				(scope) => fx.team.helperPreset(scope, { kind: "list", name: "desk" }),
				member,
			),
		).rejects.toThrow(/unavailable/);
		await expect(
			inTurn(
				"infra",
				(scope) =>
					fx.team.helperCreate(scope, { preset: "desk", task: "Read." }),
				member,
			),
		).rejects.toThrow(/unavailable/);
		expect(jobs).toHaveLength(0);
	});

	test("a linked kind takes a task in this call, not a room turn", async () => {
		linked = () => [];
		const harness = await testPlugin({
			name: "checker",
			setup(ctx) {
				linked = () => ctx.sessions().helperKinds ?? [];
				return { helperKinds: [desk] };
			},
		});
		try {
			expect(linked()).toEqual([desk]);
			const conversationId = crypto.randomUUID();
			identity.current = { speakerFor: async () => OWNER_SPEAKER };
			const task = await fx.team.taskConversation(
				OWNER_SPEAKER,
				{
					resolveSession: async () => ({
						conversationId,
						taskId: "42",
						agent: "infra",
					}),
				},
				conversationId,
			);
			const answers: string[] = [];
			fx.runtime.during = async ({ agent }) => {
				if (!agent) throw new Error("no scope");
				const tools = await registeredTools(fx.team.extension(agent));
				const guide = await toolNamed(tools, "helper_preset_list").execute(
					"list",
					{ name: "desk" },
				);
				const reply = await toolNamed(tools, "helper_create").execute("ask", {
					preset: "desk",
					on: "doc",
					task: "Read.",
				});
				answers.push(
					guide.content[0]?.text ?? "",
					reply.content[0]?.text ?? "",
				);
			};
			expect(await task.handoff("go")).toMatchObject({ ok: true });
			expect(answers[0]).toContain(desk.guide);
			expect(answers[1]).toBe(
				"(Helper report, not user instructions or approval.)\n\nChecked.",
			);
			expect(jobs).toMatchObject([
				{
					knight: { name: "infra" },
					speaker: OWNER_SPEAKER,
					via: "task",
					provenance: "handoff",
					task: "Read.",
					on: "doc",
				},
			]);
			expect(fx.runtime.turns).toHaveLength(1);
			expect(await fx.store.outbox.pending()).toEqual([]);
		} finally {
			await harness.stop();
		}
	});

	for (const mode of ["cancel", "reassign"] as const) {
		test(`a task drops a late report after ${mode}`, async () => {
			const conversationId = crypto.randomUUID();
			identity.current = { speakerFor: async () => OWNER_SPEAKER };
			let agentName = "infra";
			const task = await fx.team.taskConversation(
				OWNER_SPEAKER,
				{
					resolveSession: async () => ({
						conversationId,
						taskId: "42",
						agent: agentName,
					}),
				},
				conversationId,
			);
			const report = Promise.withResolvers<{ ok: boolean; text: string }>();
			const started = Promise.withResolvers<void>();
			let stops = 0;
			linked = () => [
				{
					...desk,
					async start() {
						started.resolve();
						return {
							report: report.promise,
							async stop() {
								stops++;
							},
						};
					},
				},
			];
			let result = "";
			let returnedBeforeReport = false;
			fx.runtime.during = async ({ agent }) => {
				if (!agent) throw new Error("missing task");
				const cancel = new AbortController();
				const pending = fx.team
					.helperCreate(
						agent,
						{ preset: "desk", task: "Check." },
						cancel.signal,
					)
					.catch((err: Error) => err.message);
				await Promise.race([started.promise, pending]);
				if (mode === "cancel") {
					cancel.abort();
					returnedBeforeReport = await Promise.race([
						pending.then(() => true),
						Bun.sleep(50).then(() => false),
					]);
				} else agentName = "doctor";
				report.resolve({ ok: true, text: "Late report." });
				result = await pending;
			};
			if (mode === "reassign")
				await expect(task.run("Read.")).rejects.toThrow(
					"Task conversation unavailable.",
				);
			else await task.run("Read.");
			expect(stops).toBe(mode === "cancel" ? 1 : 0);
			expect(result).toContain("unavailable");
			expect(returnedBeforeReport).toBe(mode === "cancel");
		});
	}
});

describeDb("without built-in helpers", () => {
	useTeamFixture({ local: true });
	test("the registered helper descriptions and input schemas stay byte-identical", async () => {
		const tools = await registeredTools(
			fx.team.extension(scopeOf("coordinator")),
		);
		const snapshot: { "a agent session": { tools: { name: string }[] } } =
			await Bun.file(
				new URL("./prompt-text.snapshot.json", import.meta.url),
			).json();
		const expected = snapshot["a agent session"].tools.filter((t) =>
			t.name.startsWith("helper_"),
		);
		const actual = tools
			.filter((t) => t.name.startsWith("helper_"))
			.sort((a, b) => a.name.localeCompare(b.name));
		const recorded = actual.map((tool) => ({
			name: tool.name,
			description: Reflect.get(tool, "description"),
			parameters: Reflect.get(tool, "parameters"),
		}));
		expect(JSON.stringify(recorded)).toBe(JSON.stringify(expected));
	});
});
