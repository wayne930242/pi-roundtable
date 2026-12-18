import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { WebSessions } from "../auth/sessions.ts";
import { rest } from "../testing/e-host.ts";
import { bootLogin } from "../testing/work-handoff-host.ts";

type App = Awaited<ReturnType<typeof bootLogin>>;

// Both the original manager and the private manager for a new campaign pass here.
// After startRun commits, core resolves the assignment once more, *after* the
// surface's final asynchronous check and before the locked dispatch decision.
function atDispatch(app: App, interrupt: () => Promise<void>) {
	const open = app.team.taskConversation;
	const submit = open?.withSubmission;
	if (!open || !submit) throw new Error("missing submission");
	open.withSubmission = (speaker, manager, request, send) => {
		const start = manager.startRun;
		const resolve = manager.resolveSession;
		if (!start) throw new Error("missing publication");
		let published = false;
		manager.startRun = async (id) => {
			const lease = await start(id);
			published = true;
			return lease;
		};
		manager.resolveSession = async (id) => {
			const live = await resolve(id);
			if (published && live && id === request.conversationId) {
				published = false;
				await interrupt();
			}
			return live;
		};
		return submit(speaker, manager, request, send);
	};
}

async function prepare(app: App, action: string) {
	const draft = action === "draft send";
	const created = await app.book.create({
		assignee: "scout",
		title: "Check totals",
		...(draft && { work: {}, description: "Original handoff" }),
	});
	if (draft) {
		await app.book.startDraft(created, {
			requestId: crypto.randomUUID(),
			recheck: async () => {},
			veto: () => false,
		});
	} else await app.book.change(created, { kind: "newSession" });
	const task = await app.book.get(created.id);
	const id = task?.sessions[0]?.conversationId;
	if (!task || !id) throw new Error("missing session");
	const campaign = action === "followup" || action === "again";
	if (campaign) {
		app.controls.during = async ({ speaker, agent, channel }) => {
			await app.ledger.forTurn({ speaker, agent, channel }).closeCampaign?.({
				result: "Seven",
				evidence: "Appendix",
				unfinished: [],
			});
		};
		const conversation = await app.team.taskConversation?.(
			app.speaker,
			app.book,
			id,
		);
		expect((await conversation?.run("check"))?.ok).toBe(true);
		delete app.controls.during;
	}
	const current =
		action === "resume"
			? await app.book.change(task, { kind: "complete" })
			: task;
	const route = campaign ? "campaign-history" : "sessions";
	const op = action.endsWith(" send") ? "send" : action;
	return { current, id, path: `tasks/${task.id}/${route}/${id}/${op}` };
}

describeDb("cross-host login loss after the last web check", () => {
	for (const action of [
		"start",
		"send",
		"resume",
		"draft send",
		"campaign send",
		"followup",
		"again",
	]) {
		const campaigns = ["campaign send", "followup", "again"].includes(action);
		for (const login of ["live", "logout", "replacement"]) {
			test(`${action}: ${login} at dispatch`, async () => {
				const app = await bootLogin(campaigns);
				try {
					const { current, id, path } = await prepare(app, action);
					const sessions = new WebSessions(app.host.context.database(), {
						days: 1,
					});
					const signIn = () => sessions.create(app.actor("owner"), app.owner);
					const { token } = await signIn();
					const live = login === "live";
					const before = app.turns.length;
					const original = (await app.book.history(id))?.messages;
					if (!original) throw new Error("missing history");
					let crossed = false;
					atDispatch(app, async () => {
						if (!live) {
							if (!(await sessions.end(token)))
								throw new Error("logout failed");
							if (login === "replacement") await signIn();
						}
						crossed = app.turns.length === before;
					});
					const handoff = action === "start";
					const text = handoff ? "Task: Check totals" : "Which table?";
					const response = await rest(app, path, {
						method: "POST",
						headers: {
							"x-task-principal": encodeURIComponent(app.owner),
							cookie: `__Secure-rt_session=${token}`,
						},
						body: JSON.stringify({
							version: current.version,
							assignmentVersion: current.assignmentVersion,
							requestId: crypto.randomUUID(),
							...(!handoff && { text }),
						}),
					});
					expect(crossed).toBeTrue();
					const saved = await app.book.get(current.id);
					expect(saved?.status).toBe("open");
					const again = action === "again";
					expect(saved?.sessions).toHaveLength(again ? 2 : 1);
					const target = saved?.sessions.at(-1)?.conversationId;
					if (!target) throw new Error("missing submitted link");
					const prior = again ? [] : original;
					const messages = (await app.book.history(target))?.messages;
					expect(messages?.slice(0, prior.length)).toEqual(prior);
					if (again)
						expect((await app.book.history(id))?.messages).toEqual(original);
					const added = messages?.slice(prior.length);
					expect(added?.[0]).toMatchObject({
						role: handoff ? "handoff" : "user",
						text,
					});
					expect({
						turns: app.turns.length - before,
						replies: added?.filter((m) => m.role === "assistant").length,
					}).toEqual({ turns: Number(live), replies: Number(live) });
					expect(added).toHaveLength(live ? 2 : 1);
					expect(response.status).toBe(live ? 200 : 404);
					if (live) {
						expect(app.turns[before]?.agent?.task?.conversationId).toBe(target);
						expect(app.turns[before]?.text).toContain(text);
						expect(added?.[1]).toMatchObject({
							role: "assistant",
							text: "done",
						});
					} else {
						expect(await response.json()).toEqual({
							error: "There is no such API.",
						});
						const cards = await app.book.statusCards();
						expect(cards.find((c) => c.conversationId === target)?.status).toBe(
							"blocked",
						);
					}
					if (campaigns) {
						const campaign = await app.book.campaign?.(target);
						expect(!!campaign).toBe(live || action === "followup");
					}
				} finally {
					await app.stop();
				}
			}, 30_000);
		}
	}
});
