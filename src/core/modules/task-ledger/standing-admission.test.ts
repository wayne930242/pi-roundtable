import { afterEach, expect, test } from "bun:test";
import { taskHandoffText } from "../../agents/agent-prompt.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import type { TaskSummary } from "./ledger.ts";

const hosts: Awaited<ReturnType<typeof draftHost>>[] = [];
type Host = (typeof hosts)[number];
async function boot(team: string, campaigns: boolean) {
	const h = await draftHost(team, { campaigns });
	hosts.push(h);
	return h;
}
async function shutdown() {
	for (const h of hosts.splice(0)) await h.stop();
}
function must<T>(value: T | undefined): T {
	if (!value) throw new Error("missing receipt");
	return value;
}
const draft = {
	work: {},
	assignee: "scout",
	title: "private title",
	description: "old document",
};
const document = "confirmed standing instructions";
const submit = (recheck = async () => {}) => ({
	requestId: crypto.randomUUID(),
	recheck,
	veto: () => false,
});
async function confirm(h: Host, task: TaskSummary, source: string | null) {
	const request = must(
		await h.book.requestStanding?.({
			taskId: task.id,
			requestId: crypto.randomUUID(),
		}),
	);
	const turns = h.runtime.turns.length;
	await h.book.confirmStanding?.({
		id: request.id,
		version: request.version,
		taskId: task.id,
		taskVersion: task.version,
		source,
		assignee: "scout",
		document,
		schedules: [{ kind: "once", date: "2099-05-01", time: "12:00" }],
	});
	const updated = must(await h.book.get(task.id));
	expect(updated.description).toBe(document);
	expect(updated.work).toEqual(task.work);
	expect(h.runtime.turns).toHaveLength(turns);
	return updated;
}

describeDb("first actual draft outing after a standing decision", () => {
	afterEach(shutdown);
	for (const manual of [true, false])
		test(`a new owner message uses the standing decision after a closed ${manual ? "draft" : "direct"} outing, never an unconfirmed edit`, async () => {
			const h = await boot(crypto.randomUUID(), true);
			const { book, runtime } = h;
			const original = await book.create({
				...draft,
				work: manual ? { source: "hidden source" } : undefined,
			});
			runtime.during = async ({ agent, channel, speaker }) => {
				await h.ledger
					.forTurn({ agent, channel, speaker })
					.closeCampaign?.({
						result: "old",
						evidence: "table",
						unfinished: [],
					});
			};
			const from = manual
				? (await book.startDraft(original, submit())).session.conversationId
				: must(
						(await book.change(original, { kind: "newSession" })).sessions.at(
							-1,
						),
					).conversationId;
			if (!manual)
				expect((await (await h.open(from)).run("initial")).ok).toBe(true);
			const first = must(await book.campaign?.(from));
			const confirmed = await confirm(
				h,
				must(await book.get(original.id)),
				null,
			);
			const edited = await book.change(confirmed, {
				kind: "edit",
				title: "hidden title",
				description: "unconfirmed later edit",
			});
			let seen: TaskSummary | undefined;
			runtime.during = async ({ agent, channel, speaker }) => {
				seen = await h.ledger
					.forTurn({ agent, channel, speaker })
					.get(original.id);
			};
			const text = "check with current data";
			const next = must(
				await book.startCampaign?.(edited, { ...submit(), from, text }),
			);
			expect(next.status).toBe("answered");
			expect(runtime.turns.at(-1)?.text).toBe(text);
			expect(seen).toMatchObject({
				description: document,
				title: "",
				handoff: "",
			});
			expect(await book.campaign?.(next.session.conversationId)).toMatchObject({
				brief: {
					description: document,
					version: confirmed.version,
					title: "",
					handoff: "",
				},
			});
			expect(await book.campaign?.(from)).toEqual(first);
		});
	for (const again of [false, true]) {
		test(`a stopped ${again ? "repeat" : "initial"} link uses the standing confirmation, not the spent opening or a later edit`, async () => {
			const h = await boot(crypto.randomUUID(), true);
			const task = await h.book.create(draft);
			const first = again ? await h.book.startDraft(task, submit()) : undefined;
			const source = first?.session.conversationId ?? null;
			const previous = source ? await h.book.campaign?.(source) : undefined;
			const item = source
				? must(
						await h.book.createTodo?.({
							conversationId: source,
							assignee: "scout",
							title: "carried",
						}),
					)
				: undefined;
			let stopped = false;
			const request = submit(async () => {
				const card = (await h.book.statusCards({ requests: true })).find(
					(c) => c.requestId === request.requestId,
				);
				if (card && !stopped)
					stopped =
						(await (
							await h.open(card.conversationId)
						).stopRequest?.(request.requestId)) === true;
			});
			const start = again ? must(h.book.startNextCampaign) : h.book.startDraft;
			const pending = await start(must(await h.book.get(task.id)), request);
			expect(pending.status).toBe("stopped");
			const id = pending.session.conversationId;
			expect(await h.book.campaign?.(id)).toBeUndefined();
			const before = must(await h.book.get(task.id));
			const updated = await confirm(h, before, source);
			await h.book.change(updated, {
				kind: "edit",
				title: "private",
				description: "unconfirmed edit",
			});
			let seen: unknown;
			h.runtime.during = async ({ agent, speaker, channel }) => {
				const v = h.ledger.forTurn({ agent, speaker, channel });
				seen = {
					document: (await v.get(task.id))?.description,
					items: (await v.listTodosPage?.({ conversationId: id, limit: 5 }))
						?.todos,
				};
			};
			expect((await (await h.open(id)).run("continue")).ok).toBe(true);
			expect(await h.book.campaign?.(id)).toMatchObject({
				brief: {
					version: updated.version,
					title: "",
					handoff: "",
					description: document,
				},
			});
			expect(seen).toEqual({ document, items: item ? [item] : [] });
			if (source) expect(await h.book.campaign?.(source)).toEqual(previous);
		});
	}
	test("an initial handoff on a pre-campaign host remains history and cannot block the first standing handoff", async () => {
		const team = crypto.randomUUID();
		const legacy = await boot(team, false);
		const task = await legacy.book.create(draft);
		const original = await legacy.book.startDraft(task, submit());
		await shutdown();
		const h = await boot(team, true);
		const updated = await confirm(h, must(await h.book.get(task.id)), null);
		const next = must(await h.book.startNextCampaign?.(updated, submit()));
		expect(next.status).toBe("answered");
		expect(h.runtime.turns.map((t) => t.text)).toEqual([
			taskHandoffText(document),
		]);
		expect(
			await h.book.campaign?.(original.session.conversationId),
		).toBeUndefined();
		expect(await h.book.campaign?.(next.session.conversationId)).toMatchObject({
			brief: { description: document, version: updated.version },
		});
	});
});
