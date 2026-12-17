import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IDENTITY, TASK_LEDGER } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import {
	ADA_DISCORD,
	agentReply,
	BOB_DISCORD,
	type Booted,
	boot,
	Client,
	ENTRY_CHANNEL,
	GUIDE,
	ofType,
	rest,
} from "../testing/app-host.ts";
import { sessionFile } from "../testing/fixtures.ts";

describeDb("ledger exchanges in views shared by two owners", () => {
	let app: Booted;
	let tools: string[];

	beforeAll(async () => {
		app = await boot({
			auth: "verifier",
			secondOwner: true,
			ledger: true,
			conversations: true,
		});
		// Generate cases from the installed tools, independently of the privacy predicate.
		tools = app.host.context
			.sessions()
			.plan.tools.filter((t) => t.name.startsWith("tool:task_"))
			.map((t) => t.name.slice("tool:".length));
		expect(tools).toContain("task_search");
		expect(tools).toContain("task_report");
		// Even after campaign opt-out, older sessions can contain these exchanges.
		tools.push("rt", "todo");
	}, 30_000);
	afterAll(async () => {
		app?.closeClients();
		await app?.stop();
	});

	test("a runtime's ledger previews never reach another owner focused on the room", async () => {
		const bob = await Client.open(app, { "x-actor": "owner2" });
		const ada = await Client.open(app, { "x-actor": "owner" });
		if (!ada || !bob) throw new Error("both owners must be admitted");
		bob.send({ type: "hello", visible: true, focus: GUIDE });
		ada.send({ type: "hello", visible: true, focus: GUIDE });
		bob.send({ type: "send", id: "first", room: GUIDE, text: "ready" });
		await bob.take(agentReply("guide"));
		app.scripts.set("check-ledger", async ({ progress }) => {
			for (const tool of [...tools, "task_other"]) {
				const preview =
					tool === "task_other" ? "ordinary" : `PRIVATE_ARG_${tool}`;
				progress?.({ type: "tool_start", id: tool, tool, preview });
				progress?.({
					type: "tool_end",
					id: tool,
					tool,
					ok: false,
					refused: "declined",
				});
			}
			return { ok: true, text: "done" };
		});
		ada.send({ type: "send", id: "second", room: GUIDE, text: "check-ledger" });
		await bob.take(agentReply("guide"));
		const events = bob.frames
			.filter(ofType("progress"))
			.map((frame) => frame.event);
		expect(events).toContainEqual({
			type: "tool_start",
			id: "task_other",
			tool: "task_other",
			preview: "ordinary",
		});
		expect(events.filter((event) => event.type === "tool_start")).toHaveLength(
			tools.length + 1,
		);
		expect(JSON.stringify(bob.frames)).not.toContain("PRIVATE_ARG_");
	});

	for (const archive of [undefined, "older"]) {
		test(`only ordinary exchanges reach the ${archive ? "archived" : "live"} Discord transcript`, async () => {
			const dir = join(
				app.dataDir,
				"sessions",
				`discord_${ENTRY_CHANNEL}`,
				...(archive ? ["archive", archive] : []),
			);
			mkdirSync(dir, { recursive: true });
			const messages = tools.flatMap((name) => [
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: `interrupted-${name}`,
							name,
							arguments: { text: `PRIVATE_ARG_${name}` },
							argumentsError: `PRIVATE_INPUT_${name}`,
						},
					],
				},
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: name,
							name,
							arguments: { query: `PRIVATE_ARG_${name}` },
						},
					],
				},
				{
					role: "toolResult",
					toolCallId: name,
					toolName: name,
					details: { privateTo: ADA_DISCORD },
					content: [{ type: "text", text: `PRIVATE_RESULT_${name}` }],
				},
				{
					role: "toolResult",
					toolCallId: `failed-${name}`,
					toolName: name,
					isError: true,
					content: `PRIVATE_ERROR_${name}`,
				},
			]);
			writeFileSync(
				join(dir, "history.jsonl"),
				sessionFile([
					...messages,
					{
						role: "assistant",
						content: [
							{
								type: "toolCall",
								id: "other",
								name: "calendar",
								arguments: { query: "ordinary" },
							},
						],
					},
					{
						role: "toolResult",
						toolCallId: "other",
						toolName: "calendar",
						content: "public result",
					},
				]),
			);
			const path = `conversations/${encodeURIComponent(`discord:${ENTRY_CHANNEL}`)}${archive ? `?archive=${archive}` : ""}`;
			for (const who of ["owner2", "owner"]) {
				const response = await rest(app, path, { who });
				expect(response.status).toBe(200);
				const body = await response.text();
				expect(body).toContain("ordinary");
				expect(body).toContain("public result");
				expect(body).not.toContain("PRIVATE_");
			}
		});
	}

	test("the ledger itself remains readable only by the task's owner", async () => {
		const { services } = app.host.context;
		const book = async (id: string) =>
			services
				.get(TASK_LEDGER)
				.forOwner(await services.get(IDENTITY).speakerFor(id));
		const ada = await book(ADA_DISCORD);
		const bob = await book(BOB_DISCORD);
		const task = await ada.create({ title: "PRIVATE_TITLE" });
		expect((await ada.get(task.id))?.title).toBe(task.title);
		expect(await bob.get(task.id)).toBeUndefined();
	});
});
