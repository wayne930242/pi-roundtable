import { afterAll, beforeAll, expect, test } from "bun:test";
import type { TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type {
	StandingRequestView,
	TaskSessionReceipt,
	TaskTurnView,
} from "../api-types.ts";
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
	const revision = ({ version, assignmentVersion }: TaskSummary) => ({
		version,
		assignmentVersion,
	});
	const start = (task: TaskSummary) => ({
		...revision(task),
		requestId: crypto.randomUUID(),
	});
	const document = "confirmed standing brief";
	async function promote(assignee: string, prepare = false) {
		const draft = await app.book.create({
			work: {},
			assignee: "scout",
			description: "initial draft",
		});
		const path = `tasks/${draft.id}`;
		const first = await ok<TaskTurnView>(
			await post(`${path}/start`, start(draft)),
		);
		const current = async () => {
			const task = await app.book.get(draft.id);
			if (!task) throw new Error("missing task");
			return task;
		};
		const source = first.session.conversationId;
		const original = await app.book.campaign?.(source);
		expect(original?.brief.description).toBe("initial draft");
		const count = app.turns.length;
		if (prepare) {
			const assigned = await app.book.change(await current(), {
				kind: "assign",
				agent: assignee,
				handoff: "private notes",
			});
			await ok(await post(`${path}/sessions`, revision(assigned)));
		}
		const before = await current();
		const requests = `${path}/standing/requests`;
		const { id } = await ok<StandingRequestView>(
			await post(requests, { requestId: crypto.randomUUID() }),
		);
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
		const edited = await app.book.change(confirmed, {
			kind: "edit",
			title: "private title",
			description: "unconfirmed edit",
		});
		expect(await app.book.standingSchedules?.(draft.id)).toEqual([]);
		expect(app.turns).toHaveLength(count);
		return {
			path,
			current,
			confirmed,
			edited,
			before,
			source,
			original,
			count,
		};
	}
	for (const action of ["send", "start"]) {
		test(`after a reassigned repeat, generic prepare → ${action} cannot launch a new outing`, async () => {
			const { path, current, edited } = await promote("old");
			const repeated = await ok<TaskTurnView>(
				await post(`${path}/standing/start`, start(edited)),
			);
			expect(repeated.status).toBe("answered");
			const latest = await current();
			const count = app.turns.length;
			const response = await post(`${path}/sessions`, revision(latest));
			// Exercise the old client to the actual dispatch if preparation regresses.
			if (response.ok) {
				const { session } = await ok<TaskSessionReceipt>(response);
				await post(`${path}/sessions/${session.conversationId}/${action}`, {
					...start(await current()),
					...(action === "send" && { text: "ordinary first sentence" }),
				});
				expect(
					await app.book.campaign?.(session.conversationId),
				).toBeUndefined();
			}
			expect(response.status).toBe(409);
			expect(await current()).toEqual(latest);
			expect(app.turns).toHaveLength(count);
			const link = `${path}/sessions/${repeated.session.conversationId}`;
			await ok(
				await post(`${link}/send`, { ...start(latest), text: "continue" }),
			);
			expect(app.turns.at(-1)?.text).toBe("continue");
			expect(app.turns).toHaveLength(count + 1);
		});
	}
	for (const action of ["send", "start", "resume"]) {
		test(`previously prepared ${action}: only a typed opening with the confirmed brief can run`, async () => {
			const { path, current, confirmed, edited } = await promote("old", true);
			const session = edited.sessions.at(-1);
			if (!session) throw new Error("missing prepared session");
			const { conversationId } = session;
			const count = app.turns.length;
			const task =
				action === "resume"
					? await app.book.change(edited, { kind: "complete" })
					: edited;
			const text = "use the table";
			const response = await post(
				`${path}/sessions/${conversationId}/${action}`,
				{
					...start(task),
					...(action !== "start" && { text }),
				},
			);
			if (action === "start") {
				expect(app.turns.slice(count).map((turn) => turn.text)).toEqual([]);
				expect(response.status).toBe(409);
				expect(await app.book.campaign?.(conversationId)).toBeUndefined();
				expect((await app.book.history(conversationId))?.messages).toEqual([]);
			} else {
				expect(response.status).toBe(200);
				expect(app.turns.slice(count).map((turn) => turn.text)).toEqual([text]);
				expect(await app.book.campaign?.(conversationId)).toMatchObject({
					agent: "old",
					brief: {
						version: confirmed.version,
						title: "",
						description: document,
						handoff: "",
					},
					opening: { role: "user", text },
				});
			}
			expect((await current()).description).toBe(edited.description);
		});
	}
	for (const assignee of ["old", "scout"]) {
		test(`scout to ${assignee}: after last removal only the confirmed assignment and document can repeat`, async () => {
			const {
				path,
				current,
				confirmed,
				edited,
				before,
				source,
				original,
				count,
			} = await promote(assignee);
			const repeat = `${path}/standing/start`;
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
			await expect(
				app.book.change(back, { kind: "newSession" }),
			).rejects.toMatchObject({ code: "conflict" });
			expect((await current()).sessions).toHaveLength(2);
			expect(app.turns).toHaveLength(count + 1);
		});
	}
});
