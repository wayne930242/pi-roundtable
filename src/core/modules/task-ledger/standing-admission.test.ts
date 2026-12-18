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
				await h.ledger.forTurn({ agent, channel, speaker }).closeCampaign?.({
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
	async function prepare(h: Host) {
		const task = await h.book.create({ ...draft, assignee: "guide" });
		const first = await h.book.startDraft(task, submit());
		const assigned = await h.book.change(must(await h.book.get(task.id)), {
			kind: "assign",
			agent: "scout",
			handoff: "private assignment",
		});
		const saved = await h.book.change(assigned, { kind: "newSession" });
		const id = must(saved.sessions.at(-1)).conversationId;
		return { saved, id, from: first.session.conversationId };
	}
	for (const legacy of [false, true]) {
		test(`a stored generic link cannot replay a handoff after promotion (legacy=${legacy})`, async () => {
			const team = crypto.randomUUID();
			const original = await boot(team, !legacy);
			const { saved, id, from } = await prepare(original);
			if (legacy) await shutdown();
			const h = legacy ? await boot(team, true) : original;
			const confirmed = await confirm(h, saved, legacy ? null : from);
			await h.book.change(confirmed, {
				kind: "edit",
				title: "private edit",
				description: "private document",
			});
			const before = h.runtime.turns.length;
			const handle = await h.open(id);
			await expect(handle.handoff("private document")).rejects.toMatchObject({
				code: "conflict",
			});
			expect(h.runtime.turns).toHaveLength(before);
			expect((await h.book.history(id))?.messages).toEqual([]);
		});
		test(`promotion after publication defeats an unconfirmed queued handoff (legacy=${legacy})`, async () => {
			const team = crypto.randomUUID();
			const original = await boot(team, !legacy);
			const { saved, id, from } = await prepare(original);
			if (legacy) await shutdown();
			const h = legacy ? await boot(team, true) : original;
			let promoted = false;
			const count = h.runtime.turns.length;
			const result = (await h.open(id)).handoff(saved.handoff, async () => {
				if (
					!promoted &&
					(await h.book.statusCards()).some(
						(card) => card.conversationId === id,
					)
				) {
					await confirm(h, saved, legacy ? null : from);
					promoted = true;
				}
			});
			await expect(result).rejects.toMatchObject({ code: "conflict" });
			expect(promoted).toBeTrue();
			expect(h.runtime.turns).toHaveLength(count);
			expect(await h.book.campaign?.(id)).toBeUndefined();
		});
	}
	test("an upgraded legacy link retains ordinary speech but never exposes later draft edits to the worker", async () => {
		const team = crypto.randomUUID();
		const { saved, id } = await prepare(await boot(team, false));
		await shutdown();
		const h = await boot(team, true);
		const confirmed = await confirm(h, saved, null);
		await h.book.change(confirmed, {
			kind: "edit",
			title: "private edit",
			description: "private document",
		});
		let seen: unknown;
		h.runtime.during = async ({ agent, channel, speaker }) => {
			const reader = h.ledger.forTurn({ agent, channel, speaker });
			seen = {
				task: await reader.get(saved.id),
				hits: await reader.list({ query: "private" }),
			};
		};
		expect((await (await h.open(id)).run("continue")).ok).toBeTrue();
		expect(seen).toMatchObject({
			task: { title: "", description: document, handoff: "" },
			hits: [],
		});
		expect(await h.book.campaign?.(id)).toBeUndefined();
	});
	async function oldLink(
		h: Host,
		task: TaskSummary,
		enabled: boolean,
		pin?: string,
	) {
		const id = crypto.randomUUID();
		// Older writers could prepare a generic link, or reserve a repeat
		// with the mutable description but no standing brief version.
		await h.sql`WITH t AS (UPDATE ledger_tasks SET version=version+1 WHERE id=${task.id} RETURNING *)
			INSERT INTO ledger_events (team_id,owner_id,task_id,version,at,agent,change,assignment_version,conversation_id,session_agent,campaign_enabled,campaign_document)
			SELECT team_id,owner_id,id,version,now(),NULL,'{"kind":"newSession"}',assignment_version,${id},assignee,${enabled},${pin ?? null} FROM t`;
		return id;
	}
	test("a stopped older repeat with an unversioned draft copy cannot override the standing confirmation", async () => {
		const h = await boot(crypto.randomUUID(), true);
		const initial = await h.book.create(draft);
		const first = await h.book.startDraft(initial, submit());
		const approved = await confirm(
			h,
			must(await h.book.get(initial.id)),
			first.session.conversationId,
		);
		const edited = await h.book.change(approved, {
			kind: "edit",
			title: "private",
			description: "unconfirmed copy",
		});
		const id = await oldLink(h, edited, true, edited.description);
		expect((await (await h.open(id)).run("continue")).ok).toBeTrue();
		expect((await h.book.campaign?.(id))?.brief).toEqual({
			version: approved.version,
			title: "",
			description: document,
			handoff: "",
		});
	});
	for (const enabled of [true, false])
		test(`a prepared link saved after an assignment round trip has no standing grant (campaigns=${enabled})`, async () => {
			const h = await boot(crypto.randomUUID(), true);
			const { saved, from } = await prepare(h);
			const standing = await confirm(h, saved, from);
			const away = await h.book.change(standing, {
				kind: "assign",
				agent: "guide",
			});
			const back = await h.book.change(away, {
				kind: "assign",
				agent: "scout",
				handoff: "private notes",
			});
			const id = await oldLink(h, back, enabled);
			const before = h.runtime.turns.length;
			await expect((await h.open(id)).run("hello")).rejects.toMatchObject({
				code: "conflict",
			});
			expect(h.runtime.turns).toHaveLength(before);
			expect(await h.book.campaign?.(id)).toBeUndefined();
			expect((await h.book.history(id))?.messages).toEqual([]);
		});
	test("an explicitly reviewed first assignment is not permission for a second outing from its closing", async () => {
		const h = await boot(crypto.randomUUID(), true);
		const confirmed = await confirm(h, await h.book.create(draft), null);
		const changed = await h.book.change(confirmed, {
			kind: "assign",
			agent: "guide",
		});
		const one = await h.book.change(changed, {
			kind: "edit",
			title: "",
			description: "one time only",
		});
		h.runtime.during = async ({ agent, channel, speaker }) => {
			await h.ledger.forTurn({ agent, channel, speaker }).closeCampaign?.({
				result: "done",
				evidence: "checked",
				unfinished: [],
			});
		};
		const { session } = await h.book.startDraft(one, {
			...submit(),
			confirmStandingOnce: must(one.standingReview),
		});
		h.runtime.during = undefined;
		const from = session.conversationId;
		expect((await h.book.campaign?.(from))?.brief.description).toBe(
			one.description,
		);
		expect(await h.book.closing?.(one.id, from)).toBeDefined();
		const latest = must(await h.book.get(one.id));
		await expect(
			must(h.book.startCampaign)(latest, {
				...submit(),
				from,
				text: "new outing",
			}),
		).rejects.toMatchObject({ code: "conflict" });
		expect(h.runtime.turns).toHaveLength(1);
		expect(await h.book.get(one.id)).toEqual(latest);
	});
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
