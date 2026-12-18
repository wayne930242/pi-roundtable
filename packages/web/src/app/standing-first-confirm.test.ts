import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskLedger, TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type {
	StandingRequestView,
	TaskSummaryView,
	TasksView,
	TaskTurnView,
} from "../api-types.ts";
import { WebSessions } from "../auth/sessions.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff, bootLogin } from "../testing/work-handoff-host.ts";

const document = "Approved standing document";
const newer = "  Changed **document**\n\nReferences\nfile.md\n";
const start = ({ version, assignmentVersion }: TaskSummary) => ({
	version,
	assignmentVersion,
	requestId: crypto.randomUUID(),
});
async function ok<T>(response: Response): Promise<T> {
	expect(response.status).toBe(200);
	return JSON.parse(await response.text());
}

describeDb("first manual standing handoff", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	let forOwner: TaskLedger["forOwner"];
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true });
		forOwner = app.ledger.forOwner;
	}, 30000);
	afterEach(() => {
		app.ledger.forOwner = forOwner;
		delete app.controls.verify;
	});
	afterAll(async () => app?.stop());
	function http(path: string, body?: unknown) {
		return rest(app, path, {
			who: "owner",
			headers: { "x-task-principal": encodeURIComponent(app.owner) },
			...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
		});
	}
	async function standing(assignee = "old", remove = false) {
		const task = await app.book.create({
			work: {},
			assignee: "scout",
			description: "original draft",
		});
		const path = `tasks/${task.id}`;
		const requests = `${path}/standing/requests`;
		const { id } = await ok<StandingRequestView>(
			await http(requests, { requestId: crypto.randomUUID() }),
		);
		await ok(
			await http(`${requests}/${id}/confirm`, {
				version: 1,
				taskVersion: task.version,
				source: null,
				document,
				assignee,
				schedules: [{ kind: "once", date: "2099-01-02", time: "15:30" }],
			}),
		);
		const current = async () => {
			const saved = await app.book.get(task.id);
			if (!saved) throw Error("missing draft");
			return saved;
		};
		const confirmed = await current();
		if (remove)
			await ok(
				await http(`${path}/standing/schedules/0/remove`, {
					id,
					taskVersion: confirmed.version,
				}),
			);
		const read = async () => ok<TaskSummaryView>(await http(path));
		const first = (body: unknown) => http(`${path}/start`, body);
		return { confirmed, path, first, current, read };
	}
	for (const assignee of ["old", "scout"]) {
		test(`${assignee}: unchanged brief starts directly despite unrelated revisions`, async () => {
			const { confirmed, first, read } = await standing(assignee, true);
			const titled = await app.book.change(confirmed, {
				kind: "edit",
				title: "renamed",
				description: document,
			});
			const saved = await app.book.change(titled, {
				kind: "progress",
				text: "private",
			});
			expect((await read()).standingReview).toBeUndefined();
			await ok(await first(start(saved)));
			expect(app.turns.at(-1)?.agent?.name).toBe(assignee);
			expect(app.turns.at(-1)?.text).toEndWith(document);
		});
		for (const change of ["edit", "edit back", "assign", "assign back"]) {
			test(`${assignee}: ${change} after the last removal cannot silently start, even through an old client`, async () => {
				const { confirmed, first, current, read } = await standing(
					assignee,
					true,
				);
				const edit = change.startsWith("edit");
				let saved = await app.book.change(
					confirmed,
					edit
						? { kind: "edit", title: "private", description: newer }
						: { kind: "assign", agent: "guide", handoff: "private" },
				);
				if (change.endsWith("back"))
					saved = await app.book.change(
						saved,
						edit
							? { kind: "edit", title: "", description: document }
							: { kind: "assign", agent: assignee },
					);
				const count = app.turns.length;
				expect((await first(start(saved))).status).toBe(409);
				expect((await current()).work?.initial).toBeUndefined();
				expect(app.turns).toHaveLength(count);
				const shown = await read();
				expect(shown.standingReview).toBeString();
				const list = await ok<TasksView>(await http("tasks?limit=20"));
				expect(list.tasks.find((t) => t.id === saved.id)).toMatchObject({
					standingReview: shown.standingReview,
				});
				const result = await ok<TaskTurnView>(
					await first({
						...start(saved),
						confirmStandingOnce: shown.standingReview,
					}),
				);
				expect(app.turns).toHaveLength(count + 1);
				expect(app.turns.at(-1)?.agent?.name).toBe(
					change === "assign" ? "guide" : assignee,
				);
				expect(app.turns.at(-1)?.text).toEndWith(saved.description);
				expect(
					await app.book.campaign?.(result.session.conversationId),
				).toMatchObject({
					brief: {
						version: saved.version,
						title: "",
						description: saved.description,
						handoff: "",
					},
					opening: { role: "handoff", text: saved.description },
				});
				expect((await read()).standingReview).toBeUndefined();
				expect(await app.book.standingSchedules?.(saved.id)).toEqual([]);
			});
		}
	}
	test("the ledger itself rejects an unreviewed changed opening", async () => {
		const { confirmed, current } = await standing();
		const saved = await app.book.change(confirmed, {
			kind: "edit",
			title: "",
			description: newer,
		});
		await expect(
			app.book.startDraft(saved, {
				requestId: crypto.randomUUID(),
				recheck: async () => {},
				veto: () => false,
			}),
		).rejects.toMatchObject({ code: "conflict" });
		expect((await current()).sessions).toEqual([]);
	});
	test("confirmation covers one exact revision and one dispatch, never the schedule or repeat", async () => {
		const { confirmed, first, current, read, path } = await standing();
		const before = await ok(await http(`${path}/standing`));
		const saved = await app.book.change(confirmed, {
			kind: "edit",
			title: "",
			description: newer,
		});
		const stale = (await read()).standingReview;
		const changed = await app.book.change(saved, {
			kind: "edit",
			title: "",
			description: `${newer} `,
		});
		const count = app.turns.length;
		expect(
			(await first({ ...start(saved), confirmStandingOnce: stale })).status,
		).toBe(409);
		expect(
			(await first({ ...start(changed), confirmStandingOnce: stale })).status,
		).toBe(409);
		const confirmStandingOnce = (await read()).standingReview;
		const input = { ...start(changed), confirmStandingOnce };
		const results = await Promise.all([
			first(input),
			first(input),
			first({ ...start(changed), confirmStandingOnce }),
		]);
		expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
			200, 409, 409,
		]);
		expect(app.turns).toHaveLength(count + 1);
		expect(await ok(await http(`${path}/standing`))).toEqual(before);
		const latest = await current();
		expect(latest.sessions).toHaveLength(1);
		expect(latest.work?.initial?.document).toBe(changed.description);
		const repeat = `${path}/standing/start`;
		expect(
			(await http(repeat, { ...start(latest), confirmStandingOnce })).status,
		).toBe(400);
		await ok(await http(repeat, start(latest)));
		expect(app.turns.at(-1)?.text).toEndWith(document);
	});
	for (const race of ["login", "assignment"]) {
		test(`a late ${race} change defeats an explicit confirmation`, async () => {
			const { confirmed, first, current, read } = await standing();
			const saved = await app.book.change(confirmed, {
				kind: "edit",
				title: "",
				description: newer,
			});
			const confirmStandingOnce = (await read()).standingReview;
			const count = app.turns.length;
			let interrupted = false;
			app.ledger.forOwner = (speaker) => {
				const book = forOwner(speaker);
				const open = book.startDraft;
				book.startDraft = async (...args) => {
					interrupted = true;
					if (race === "login") app.controls.verify = async () => "other";
					else await app.book.change(saved, { kind: "assign", agent: "guide" });
					return open(...args);
				};
				return book;
			};
			expect(
				(await first({ ...start(saved), confirmStandingOnce })).status,
			).toBe(race === "login" ? 404 : 409);
			expect(interrupted).toBeTrue();
			expect((await current()).sessions).toEqual([]);
			expect(app.turns).toHaveLength(count);
		});
	}
});

describeDb("standing first-start login lock", () => {
	for (const at of [1, 2])
		test(`logout from another host before ${at === 1 ? "reservation" : "dispatch"} prevents delivery`, async () => {
			const app = await bootLogin(true);
			try {
				const sessions = new WebSessions(app.host.context.database(), {
					days: 1,
				});
				const { token } = await sessions.create(app.actor("owner"), app.owner);
				const task = await app.book.create({ work: {}, assignee: "scout" });
				const request = await app.book.requestStanding?.({
					taskId: task.id,
					requestId: crypto.randomUUID(),
				});
				if (!request) throw Error("missing request");
				await app.book.confirmStanding?.({
					id: request.id,
					version: 1,
					taskId: task.id,
					taskVersion: task.version,
					source: null,
					document,
					assignee: "scout",
					schedules: [{ kind: "once", date: "2099-01-02", time: "15:30" }],
				});
				const confirmed = await app.book.get(task.id);
				if (!confirmed) throw Error("missing task");
				const saved = await app.book.change(confirmed, {
					kind: "edit",
					title: "",
					description: newer,
				});
				expect(saved.standingReview).toBeString();
				const original = app.ledger.forOwner;
				let checks = 0;
				app.ledger.forOwner = (speaker) => {
					const book = original(speaker);
					const open = book.startDraft;
					book.startDraft = (task, input) =>
						open(task, {
							...input,
							checkSession: async (tx) => {
								if (++checks === at)
									expect(await sessions.end(token)).toBeDefined();
								return (await input.checkSession?.(tx)) ?? true;
							},
						});
					return book;
				};
				const response = await rest(app, `tasks/${task.id}/start`, {
					method: "POST",
					headers: {
						"x-task-principal": encodeURIComponent(app.owner),
						cookie: `__Secure-rt_session=${token}`,
					},
					body: JSON.stringify({
						...start(saved),
						confirmStandingOnce: saved.standingReview,
					}),
				});
				expect(checks).toBe(at);
				expect(response.status).toBe(404);
				expect(app.turns).toEqual([]);
				const latest = await app.book.get(task.id);
				expect(latest?.sessions).toHaveLength(at - 1);
				if (latest?.work?.initial)
					expect(
						await app.book.campaign?.(latest.work.initial.conversationId),
					).toBeUndefined();
			} finally {
				await app.stop();
			}
		}, 30000);
});
