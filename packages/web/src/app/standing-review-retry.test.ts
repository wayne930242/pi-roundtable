import { afterAll, beforeAll, expect, test } from "bun:test";
import { agentRoomKey } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { Client, ofType } from "../testing/e-host.ts";
import { actions, bootHandoff } from "../testing/work-handoff-host.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
async function coordinator(app: App) {
	const tab = await Client.open(app, "owner");
	if (!tab) throw new Error("socket refused");
	try {
		await tab.take(ofType("ready"));
		tab.send({
			type: "send",
			id: crypto.randomUUID(),
			room: agentRoomKey(app.surface, "guide"),
			text: "review pending work",
		});
		await tab.take(
			(frame) => frame.type === "message" && frame.message.text === "done",
		);
		const turn = app.turns.at(-1);
		if (!turn?.byMessage) throw new Error("missing direct turn");
		const tool = (await actions(app.host, turn, "tool:task_")).get(
			"task_standing_review",
		);
		if (!tool) throw new Error("missing review tool");
		return tool;
	} finally {
		tab.close();
	}
}

describeDb("standing review receipts", () => {
	let app: App;
	let tool: Awaited<ReturnType<typeof coordinator>>;
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true });
		tool = await coordinator(app);
	}, 30000);
	afterAll(async () => app?.stop());
	async function pending() {
		const task = await app.book.create({ title: "Audit" });
		const request = await app.book.requestStanding?.({
			taskId: task.id,
			requestId: crypto.randomUUID(),
		});
		if (!request) throw new Error("missing request");
		const input = {
			action: "review",
			id: request.id,
			version: request.version,
			taskId: task.id,
			taskVersion: task.version,
			duplicateCheck: "No earlier audit",
			document: "Audit every month",
		};
		return { task, request, input };
	}
	async function denied(input: Record<string, unknown>) {
		const result = await tool.execute("denied", input);
		expect("isError" in result && result.isError).toBe(true);
	}
	test("progress leaves the original receipt replayable, not replaceable", async () => {
		const { task, input } = await pending();
		const receipt = await tool.execute("save", input);
		const saved = await app.book.standingRequest?.(input.id);
		expect(saved).toMatchObject({ status: "pending", version: 2 });
		expect(JSON.parse(receipt.content[0]?.text ?? "null")).toEqual(saved);
		const updated = await app.book.change(task, {
			kind: "progress",
			text: "started",
		});
		expect(updated.version).toBeGreaterThan(task.version);
		const before = await app.book.get(task.id);
		for (const change of [
			{ taskVersion: updated.version },
			{ version: 2 },
			{ duplicateCheck: "Another audit" },
			{ document: "Different duties" },
		])
			await denied({ ...input, ...change });
		const retry = await tool.execute("retry", input);
		expect(retry).toEqual(receipt);
		expect(await app.book.standingRequest?.(input.id)).toEqual(saved);
		expect(await app.book.get(task.id)).toEqual(before);
		await app.book.dismissStanding?.({ id: input.id, version: 2 }, "refuse");
		await denied(input);
	});
	test("a stale first save never creates a receipt", async () => {
		const { task, input, request } = await pending();
		await app.book.change(task, { kind: "progress", text: "started" });
		await denied(input);
		expect(await app.book.standingRequest?.(input.id)).toEqual(request);
	});
	test("replay still requires an open task", async () => {
		const { task, input } = await pending();
		await tool.execute("save", input);
		await app.book.change(task, { kind: "complete" });
		expect(await app.book.standingRequest?.(input.id)).toMatchObject({
			status: "pending",
			version: 2,
		});
		await denied(input);
	});
	for (const field of ["duplicateCheck", "document"] as const) {
		test(`${field} accepts exactly 1 MiB of UTF-8 and rejects one byte more`, async () => {
			const { input, request } = await pending();
			const limit = "📝".repeat(1024 * 256);
			await denied({ ...input, [field]: `${limit}x` });
			expect(await app.book.standingRequest?.(input.id)).toEqual(request);
			await tool.execute("save", { ...input, [field]: limit });
			const saved = await app.book.standingRequest?.(input.id);
			expect(saved?.review?.[field] === limit).toBe(true);
		});
	}
	test("losing the role or reusing the coordinator name cannot replay a receipt", async () => {
		const { task, input } = await pending();
		await tool.execute("save", input);
		await app.book.change(task, { kind: "progress", text: "started" });
		const original = app.team.coordinator;
		app.team.coordinator = () => "scout";
		try {
			await denied(input);
		} finally {
			app.team.coordinator = original;
		}
		const sql = app.host.context.database();
		const changed =
			await sql`UPDATE agents SET created_at=created_at + interval '1 second'
			WHERE guild_id=(SELECT team_id FROM ledger_tasks WHERE id=${task.id}) AND name='guide' RETURNING name`;
		expect(changed).toHaveLength(1);
		await denied(input);
		expect(await app.book.standingRequest?.(input.id)).toMatchObject({
			version: 2,
		});
	});
});
