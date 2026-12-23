import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineTool } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { Type } from "typebox";
import {
	agentReply,
	type Booted,
	boot,
	Client,
	ENTRY_CHANNEL,
	GUIDE,
	ofType,
	rest,
} from "../testing/app-host.ts";
import { sessionFile } from "../testing/fixtures.ts";

/** A plugin's private tool on this host; `diary_gone` is one whose plugin was taken off it. */
const { name: PRIVATE } = defineTool({
	name: "diary_read",
	description: "Read the diary.",
	parameters: Type.Object({}),
	minTier: "owner",
	private: true,
	run: () => "read",
});
const GONE = "diary_gone";

describeDb("a private tool's calls in views shared by two owners", () => {
	let app: Booted;
	beforeAll(async () => {
		app = await boot({
			auth: "verifier",
			secondOwner: true,
			conversations: true,
		});
	}, 30_000);
	afterAll(async () => {
		app?.closeClients();
		await app?.stop();
	});

	test("a runtime's preview of its arguments reaches no one focused on the room", async () => {
		const bob = await Client.open(app, { "x-actor": "owner2" });
		if (!bob) throw new Error("the second owner must be admitted");
		bob.send({ type: "hello", visible: true, focus: GUIDE });
		app.scripts.set("check-private", async ({ progress }) => {
			for (const tool of [PRIVATE, "diary_other"])
				progress?.({
					type: "tool_start",
					id: tool,
					tool,
					preview: `ARGS_OF_${tool}`,
				});
			return { ok: true, text: "done" };
		});
		bob.send({ type: "send", id: "one", room: GUIDE, text: "check-private" });
		await bob.take(agentReply("guide"));
		const starts = bob.frames
			.filter(ofType("progress"))
			.map((frame) => frame.event)
			.filter((event) => event.type === "tool_start");
		expect(starts).toEqual([
			{ type: "tool_start", id: PRIVATE, tool: PRIVATE },
			{
				type: "tool_start",
				id: "diary_other",
				tool: "diary_other",
				preview: "ARGS_OF_diary_other",
			},
		]);
	});

	test("a stored transcript leaves out each call and result, also once the plugin is gone", async () => {
		const dir = join(app.dataDir, "sessions", `discord_${ENTRY_CHANNEL}`);
		mkdirSync(dir, { recursive: true });
		const called = (id: string, name: string, more: object = {}) => ({
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id,
					name,
					arguments: { text: `SECRET_ARG_${id}` },
					...more,
				},
			],
		});
		const answered = (id: string, toolName: string, details?: object) => ({
			role: "toolResult",
			toolCallId: id,
			toolName,
			details,
			content: [{ type: "text", text: `SECRET_RESULT_${id}` }],
		});
		const sealed = { privateTo: "ada", sealed: true };
		writeFileSync(
			join(dir, "history.jsonl"),
			sessionFile([
				called("named", PRIVATE),
				answered("named", PRIVATE),
				// The call of a tool no longer registered is known by its result's seal, or its own.
				called("answered", GONE),
				answered("answered", GONE, sealed),
				called("unanswered", GONE, { seal: sealed }),
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "other",
							name: "calendar",
							arguments: { day: "ordinary" },
						},
					],
				},
				{
					role: "toolResult",
					toolCallId: "other",
					toolName: "calendar",
					details: { privateTo: "ada" },
					content: "shown as before",
				},
			]),
		);
		for (const who of ["owner2", "owner"]) {
			const path = `conversations/${encodeURIComponent(`discord:${ENTRY_CHANNEL}`)}`;
			const response = await rest(app, path, { who });
			expect(response.status).toBe(200);
			const body = await response.text();
			expect(body).toContain("ordinary");
			expect(body).toContain("shown as before");
			expect(body).not.toContain("SECRET_");
		}
	});
});
