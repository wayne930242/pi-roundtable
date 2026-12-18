import { afterAll, beforeAll, expect, test } from "bun:test";
import type { TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { StandingRequestView, TaskTurnView } from "../api-types.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";

describeDb("manual standing handoff", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true });
	}, 30000);
	afterAll(async () => app?.stop());
	function post(path: string, input: unknown) {
		return rest(app, path, {
			who: "owner",
			headers: { "x-task-principal": encodeURIComponent(app.owner) },
			method: "POST",
			body: JSON.stringify(input),
		});
	}
	async function ok<T>(response: Response): Promise<T> {
		expect(response.status).toBe(200);
		return JSON.parse(await response.text());
	}
	const start = ({ version, assignmentVersion }: TaskSummary) => ({
		version,
		assignmentVersion,
		requestId: crypto.randomUUID(),
	});
	for (const assignee of ["old", "scout"]) {
		test(`scout to ${assignee}: after last removal only the confirmed assignment and document can repeat`, async () => {
			const task = await app.book.create({
				work: {},
				assignee: "scout",
				description: "initial draft",
			});
			const path = `tasks/${task.id}`;
			const requests = `${path}/standing/requests`;
			const repeat = `${path}/standing/start`;
			const current = async () => {
				const saved = await app.book.get(task.id);
				if (!saved) throw new Error("task missing");
				return saved;
			};
			const first = await ok<TaskTurnView>(
				await post(`${path}/start`, start(task)),
			);
			const source = first.session.conversationId;
			const before = await current();
			const original = await app.book.campaign?.(source);
			expect(original?.brief.description).toBe("initial draft");
			const count = app.turns.length;
			const { id } = await ok<StandingRequestView>(
				await post(requests, { requestId: crypto.randomUUID() }),
			);
			const document = "confirmed standing brief";
			await ok(
				await post(`${requests}/${id}/confirm`, {
					version: 1,
					taskVersion: before.version,
					source,
					document,
					assignee,
					schedules: [{ kind: "once", date: "2099-01-02", time: "15:30" }],
				}),
			);
			const confirmed = await current();
			await ok(
				await post(`${path}/standing/schedules/0/remove`, {
					id,
					taskVersion: confirmed.version,
				}),
			);
			expect(await app.book.standingSchedules?.(task.id)).toEqual([]);
			const edited = await app.book.change(confirmed, {
				kind: "edit",
				title: "private",
				description: "unconfirmed edit",
			});
			expect(app.turns).toHaveLength(count);
			const input = start(edited);
			const next = await ok<TaskTurnView>(await post(repeat, input));
			expect(next.status).toBe("answered");
			expect(app.turns.at(-1)?.agent?.name).toBe(assignee);
			expect(app.turns.at(-1)?.text).toContain(document);
			expect(app.turns.at(-1)?.text).not.toMatch(
				/initial draft|unconfirmed edit/,
			);
			expect(
				await app.book.campaign?.(next.session.conversationId),
			).toMatchObject({
				brief: {
					version: confirmed.version,
					description: document,
					title: "",
					handoff: "",
				},
				opening: { role: "handoff", text: document },
			});
			expect(await app.book.campaign?.(source)).toEqual(original);
			const latest = await current();
			expect(latest.work).toEqual(before.work);
			expect(latest.description).toBe("unconfirmed edit");
			expect(
				(await post(repeat, { ...input, version: latest.version })).status,
			).toBe(409);
			const away = await app.book.change(latest, {
				kind: "assign",
				agent: "guide",
			});
			expect((await post(repeat, start(away))).status).toBe(409);
			const back = await app.book.change(away, {
				kind: "assign",
				agent: assignee,
			});
			expect((await post(repeat, start(back))).status).toBe(409);
			expect((await current()).sessions).toHaveLength(2);
			expect(app.turns).toHaveLength(count + 1);
		});
	}
});
