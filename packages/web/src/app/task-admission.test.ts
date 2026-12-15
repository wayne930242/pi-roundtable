import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { LedgerTask, TaskLedger, TaskLedgerView } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { Gate } from "../gate.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { earlyCases } from "../testing/task-early-cases.ts";
import { taskLeaseCases } from "../testing/task-lease-cases.ts";
import { boot, principal } from "../testing/task-runs-host.ts";
import { stopInput } from "../testing/task-stop-cases.ts";
import { TaskConversations } from "./task-conversations.ts";
import { TaskApi } from "./task-routes.ts";

const post = (body: unknown) => ({
	method: "POST",
	body: JSON.stringify(body),
});
const revision = ({ version, assignmentVersion }: LedgerTask) => ({
	version,
	assignmentVersion,
});
const owner = principal("owner");
const secret = "private task contents";

async function unexpectedProof(): Promise<never> {
	throw new Error("The fixture starts with a linked account");
}

describeDb("task admission after an account is unlinked", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	let forOwner: TaskLedger["forOwner"];
	const linked = new Set([owner, principal("other")]);
	let duringProof: (() => Promise<void>) | undefined;
	beforeAll(async () => {
		app = await boot(undefined, {
			provider: "crm",
			label: "CRM",
			status: async (id) => {
				const interrupt = duringProof;
				duringProof = undefined;
				await interrupt?.();
				return linked.has(id)
					? { linked: { subject: id, linkedAt: new Date(0) } }
					: {};
			},
			unlink: async (id) => {
				linked.delete(id);
			},
			issue: unexpectedProof,
			confirm: unexpectedProof,
			cancel: unexpectedProof,
		});
		forOwner = app.ledger.forOwner;
	}, 30_000);
	afterEach(() => {
		duringProof = undefined;
		app.actor.subject = "owner";
		app.ledger.forOwner = forOwner;
		for (const id of [owner, principal("other")]) {
			linked.add(id);
			app.onboarding.changed(id);
		}
	});
	afterAll(async () => app?.stop());

	function loseLink() {
		linked.delete(owner);
		app.onboarding.changed(owner);
	}

	// Keep the real view object: the history writer is bound to its identity.
	function onBook(interrupt: (book: TaskLedgerView) => void) {
		app.ledger.forOwner = (speaker) => {
			const book = forOwner(speaker);
			interrupt(book);
			return book;
		};
	}

	earlyCases(() => app);
	taskLeaseCases(() => app, onBook);

	function after<A extends unknown[], T>(
		operation: (...args: A) => Promise<T>,
		interrupt = loseLink,
	) {
		return async (...args: A) => {
			const result = await operation(...args);
			interrupt();
			return result;
		};
	}

	async function hidden(response: Response) {
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "There is no such API." });
	}

	async function refused(response: Response) {
		expect(linked.has(owner)).toBe(false);
		await hidden(response);
	}

	async function prepared() {
		const task = await app.book.change(
			await app.book.create({ title: secret, assignee: "scout" }),
			{ kind: "newSession" },
		);
		const id = task.sessions[0]?.conversationId;
		if (!id) throw new Error("missing task session");
		return {
			task,
			id,
			path: `tasks/${task.id}/sessions/${id}`,
			channel: `agenttask:${id}` as const,
		};
	}

	for (const action of ["start", "send", "resume"] as const) {
		for (const who of ["owner", "other"]) {
			test(`${action} waits while ${who} unlinks a required account`, async () => {
				const { task, id, path, channel } = await prepared();
				const input =
					action === "resume"
						? await app.book.change(task, { kind: "complete" })
						: task;
				const before = app.turns.length;
				const release = Promise.withResolvers<void>();
				// Handoffs wait on the queue, never on a confirmation check.
				const blocker =
					action === "start"
						? app.queue.run(channel, () => release.promise)
						: undefined;
				if (!blocker) app.checks.set(channel, release.promise);
				const request = rest(
					app,
					`${path}/${action}`,
					post({
						...revision(input),
						...(action !== "start" && { text: "yes" }),
					}),
				);
				try {
					await until(
						async () =>
							(blocker
								? app.queue.size(channel) === 2
								: app.holds.includes(channel)) || undefined,
					);
					const live = await app.book.get(task.id);
					expect(live?.status).toBe("open");
					const unlink = await rest(app, "links/crm", {
						method: "DELETE",
						who,
					});
					expect(unlink.status).toBe(200);
					const fresh = await rest(app, "tasks", { who });
					expect(fresh.status).toBe(403);
					expect(await fresh.json()).toMatchObject({ gate: true });
					release.resolve();
					const response = await request;
					expect(await app.book.get(task.id)).toEqual(live);
					const page = await app.book.history(id);
					if (who === "owner") {
						expect(app.turns.length).toBe(before);
						expect(page?.messages).toEqual([]);
						expect(
							(await app.book.statusCards()).some(
								(c) => c.conversationId === id,
							),
						).toBe(false);
						await refused(response);
					} else {
						expect(response.status).toBe(200);
						expect(app.turns.length).toBe(before + 1);
						expect(app.turns[before]?.speaker?.principalId).toBe(owner);
						expect(app.turns[before]?.confirmed).not.toBe(true);
						expect(page?.messages[0]?.role).toBe(
							action === "start" ? "handoff" : "user",
						);
					}
				} finally {
					release.resolve();
					await Promise.allSettled([request, blocker]);
					app.checks.delete(channel);
				}
			});
		}
	}

	test("losing the link during the queued revision read prevents recording the message", async () => {
		const { task, id, path, channel } = await prepared();
		const before = app.turns.length;
		onBook((book) => {
			book.get = after(book.get, () => {
				if (app.holds.includes(channel)) loseLink();
			});
		});
		const response = await rest(
			app,
			`${path}/send`,
			post({ ...revision(task), text: "yes" }),
		);
		expect((await app.book.history(id))?.messages).toEqual([]);
		expect(app.turns.length).toBe(before);
		await refused(response);
	});

	test("losing the link as the run is published vetoes dispatch and settles the lease", async () => {
		const { task, id, path } = await prepared();
		const before = app.turns.length;
		const off = await app.book.onStatusChange(loseLink);
		try {
			const response = await rest(
				app,
				`${path}/send`,
				post({ ...revision(task), text: "go" }),
			);
			expect(app.turns.length).toBe(before);
			expect((await app.book.history(id))?.messages.map((m) => m.text)).toEqual(
				["go"],
			);
			expect(
				(await app.book.statusCards()).find(
					(card) => card.conversationId === id,
				)?.status,
			).toBe("blocked");
			await refused(response);
		} finally {
			off();
		}
	});

	for (const phase of ["history", "dispatch", "stop"]) {
		test(`unlinking in the last live assignment lookup vetoes ${phase}`, async () => {
			const { task, id, path, channel } = await prepared();
			const before = app.turns.length;
			const stops = app.stops.length;
			let published = false;
			const off = await app.book.onStatusChange(() => {
				published = true;
			});
			onBook((book) => {
				let lookups = 0;
				book.resolveSession = after(book.resolveSession, () => {
					// Stop resolves once in the route, once on open and once inside stop().
					const atEffect =
						phase === "stop"
							? ++lookups === 3
							: phase === "history"
								? app.holds.includes(channel)
								: published;
					if (atEffect) loseLink();
				});
			});
			try {
				const response =
					phase === "stop"
						? await rest(
								app,
								`${path}/stop`,
								post({ assignmentVersion: task.assignmentVersion }),
							)
						: await rest(
								app,
								`${path}/send`,
								post({ ...revision(task), text: "go" }),
							);
				expect(linked.has(owner)).toBe(false);
				expect(app.stops.length).toBe(stops);
				expect(app.turns.length).toBe(before);
				expect(
					(await app.book.history(id))?.messages.map((m) => m.text),
				).toEqual(phase === "dispatch" ? ["go"] : []);
				if (phase === "dispatch")
					expect(
						(await app.book.statusCards()).find((c) => c.conversationId === id)
							?.status,
					).toBe("blocked");
				await hidden(response);
			} finally {
				off();
			}
		});
	}

	for (const phase of ["history", "dispatch"]) {
		for (const lost of ["link", "credential", "expiry", "revision"]) {
			test(`losing ${lost} in the last live lookup vetoes handoff ${phase}`, async () => {
				const { task, id, path } = await prepared();
				const before = app.turns.length;
				const expiry = app.expiresAt.getTime();
				let published = false;
				let interrupted = false;
				const off = await app.book.onStatusChange(() => {
					published = true;
				});
				onBook((book) => {
					const resolve = book.resolveSession;
					let lookups = 0;
					book.resolveSession = async (key) => {
						const live = await resolve(key);
						// Route, open, dequeue, then the check before recording the handoff.
						if (
							interrupted ||
							!(phase === "history" ? ++lookups === 4 : published)
						)
							return live;
						interrupted = true;
						if (lost === "link") loseLink();
						else if (lost === "credential") app.actor.subject = "other";
						else if (lost === "expiry") app.expiresAt.setTime(0);
						else
							await app.book.change(task, {
								kind: "edit",
								title: task.title,
								description: "not the admitted handoff",
							});
						return live;
					};
				});
				try {
					const response = await rest(
						app,
						`${path}/start`,
						post(revision(task)),
					);
					expect(interrupted).toBe(true);
					expect(app.turns.length).toBe(before);
					expect(
						(await app.book.history(id))?.messages.map((m) => m.role),
					).toEqual(phase === "dispatch" ? ["handoff"] : []);
					expect(
						(await app.book.statusCards()).find((c) => c.conversationId === id)
							?.status,
					).toBe(phase === "dispatch" ? "blocked" : undefined);
					if (lost === "revision") expect(response.status).toBe(409);
					else await hidden(response);
				} finally {
					off();
					app.expiresAt.setTime(expiry);
				}
			});
		}
	}

	for (const change of ["replace", "edit"]) {
		test(`${change} the definition during the last revision read after publication`, async () => {
			const name = `worker-${change}`;
			const input = { name, displayName: "Worker", prompt: "Read the task." };
			await app.team.createAgent(app.speaker, input);
			const task = await app.book.change(
				await app.book.create({ assignee: name }),
				{ kind: "newSession" },
			);
			const id = task.sessions[0]?.conversationId;
			if (!id) throw new Error("missing task session");
			const before = app.turns.length;
			let published = false;
			let resolved = false;
			let interrupted = false;
			const off = await app.book.onStatusChange(() => {
				published = true;
			});
			onBook((book) => {
				book.resolveSession = after(book.resolveSession, () => {
					if (published) resolved = true;
				});
				const get = book.get;
				book.get = async (key) => {
					if (resolved && !interrupted) {
						interrupted = true;
						if (change === "replace") {
							await app.team.archive(undefined, name);
							await app.team.remove(name);
							await app.team.createAgent(app.speaker, input);
						} else await app.team.update(name, { displayName: "New label" });
					}
					return get(key);
				};
			});
			try {
				const response = await rest(
					app,
					`tasks/${task.id}/sessions/${id}/send`,
					post({ ...revision(task), text: "yes" }),
				);
				expect(interrupted).toBe(true);
				expect(await app.book.get(task.id)).toEqual(task);
				if (change === "replace") {
					expect(await app.book.resolveSession(id)).toBeUndefined();
					expect(app.turns.length).toBe(before);
					await hidden(response);
				} else {
					expect(response.status).toBe(200);
					expect(app.turns.length).toBe(before + 1);
				}
			} finally {
				off();
			}
		});
	}

	for (const logout of ["current", "another"]) {
		test(`logout during stop's final lookup: ${logout} session`, async () => {
			const { task, path, channel, id } = await prepared();
			const running = rest(
				app,
				`${path}/send`,
				post({ ...revision(task), text: "hold-open" }),
			);
			await until(async () => app.pending.get(channel));
			const input = await stopInput(app, id, task.assignmentVersion);
			const before = app.stops.length;
			const ended = new Set<(session: string) => void>();
			const visitor = {
				principal: { id: owner, displayName: "Owner", disabled: false },
				speakerId: app.speaker.id,
				tier: "owner" as const,
				roles: [],
			};
			let active = true;
			const api = new TaskApi(
				app.ledger,
				{ agents: () => [] },
				{
					recheck: async () =>
						active ? { visitor } : { refusal: "signed out", status: 401 },
				},
				new Gate({ registry: { steps: () => [], waived: async () => false } }),
				new TaskConversations(app.team, ORIGIN),
			);
			onBook((book) => {
				let lookups = 0;
				book.resolveSession = after(book.resolveSession, () => {
					if (++lookups !== 3) return;
					active = logout !== "current";
					for (const notify of ended) notify(logout);
				});
			});
			const request = new Request(`${ORIGIN}/${path}/stop`, {
				...post(input),
				headers: { origin: ORIGIN },
			});
			const result = api.handle(
				request,
				`api/${path}/stop`.split("/"),
				{
					visitor,
					session: "current",
					watchSession() {
						let revoked = false;
						const notify = (id: string) => {
							if (id === "current") revoked = true;
						};
						ended.add(notify);
						return {
							veto: () => revoked,
							close: () => {
								ended.delete(notify);
							},
						};
					},
				},
				app.speaker,
			);
			try {
				if (logout === "current")
					await expect(result).rejects.toMatchObject({ status: 404 });
				else expect((await result).status).toBe(200);
				expect(app.stops.length - before).toBe(logout === "current" ? 0 : 1);
				expect(ended.size).toBe(0);
			} finally {
				app.pending.get(channel)?.({ ok: true, text: "cleanup" });
				app.pending.delete(channel);
				await running;
			}
		});
	}

	for (const phase of ["history", "dispatch"]) {
		test(`editing the task during the required link check vetoes ${phase}`, async () => {
			const { task, id, path, channel } = await prepared();
			const before = app.turns.length;
			let armed = false;
			function arm() {
				if (armed) return;
				armed = true;
				app.onboarding.changed(owner);
				duringProof = async () => {
					await app.book.change(task, {
						kind: "edit",
						title: task.title,
						description: "updated",
					});
				};
			}
			const release = Promise.withResolvers<void>();
			const off =
				phase === "dispatch" ? await app.book.onStatusChange(arm) : undefined;
			if (phase === "history") app.checks.set(channel, release.promise);
			const request = rest(
				app,
				`${path}/send`,
				post({ ...revision(task), text: "go" }),
			);
			try {
				if (phase === "history") {
					await until(async () => app.holds.includes(channel) || undefined);
					arm();
					release.resolve();
				}
				const response = await request;
				expect((await app.book.get(task.id))?.description).toBe("updated");
				expect(
					(await app.book.history(id))?.messages.map((m) => m.text),
				).toEqual(phase === "dispatch" ? ["go"] : []);
				expect(app.turns.length).toBe(before);
				expect(response.status).toBe(409);
			} finally {
				release.resolve();
				await request;
				app.checks.delete(channel);
				off?.();
			}
		});
	}

	for (const action of ["detail", "status", "write"]) {
		test(`the original credential must still stand after a slow ${action} link check`, async () => {
			const { task, id } = await prepared();
			if (action === "status") await app.book.startRun(id);
			function invalidate() {
				app.onboarding.changed(owner);
				duringProof = async () => {
					app.actor.subject = "other";
				};
			}
			onBook((book) => {
				if (action === "write") invalidate();
				else if (action === "detail") book.get = after(book.get, invalidate);
				else book.statusCards = after(book.statusCards, invalidate);
			});
			const response = await rest(
				app,
				action === "status" ? "tasks/status" : `tasks/${task.id}`,
				action === "write"
					? post({ version: task.version, change: { kind: "complete" } })
					: {},
			);
			expect(app.actor.subject).toBe("other");
			expect(await app.book.get(task.id)).toEqual(task);
			await hidden(response);
		});
	}

	test("a turn that already started cannot return its receipt after unlinking", async () => {
		const { task, path, channel } = await prepared();
		const request = rest(
			app,
			`${path}/send`,
			post({ ...revision(task), text: "hold-open" }),
		);
		try {
			const finish = await until(async () => app.pending.get(channel));
			loseLink();
			finish({ ok: true, text: secret });
			await refused(await request);
		} finally {
			app.pending.get(channel)?.({ ok: true, text: "cleanup" });
			app.pending.delete(channel);
			await request;
		}
	});

	for (const read of [
		"list",
		"previews",
		"detail",
		"history",
		"file",
	] as const) {
		test(`withholds ${read} when the required link disappears during the read`, async () => {
			const { task, id, path } = await prepared();
			const answer = "private conversation contents";
			const bytes = "private attachment contents";
			await app.seedTaskTurn(owner, id, "request", {
				ok: true,
				text: answer,
				files: [{ name: "notes.txt", data: new TextEncoder().encode(bytes) }],
			});
			const file = (await app.book.history(id))?.messages.at(-1)?.files[0]?.id;
			if (!file) throw new Error("missing task attachment");
			const routes = {
				list: ["tasks", secret],
				previews: ["tasks?previews=1", answer],
				detail: [`tasks/${task.id}`, secret],
				history: [`${path}/history`, answer],
				file: [`${path}/files/${file}`, bytes],
			} as const;
			const [url, canary] = routes[read];
			const control = await rest(app, url);
			expect(control.status).toBe(200);
			expect(await control.text()).toContain(canary);
			onBook((book) => {
				if (read === "detail") book.get = after(book.get);
				else if (read === "history") book.history = after(book.history);
				else if (read === "file") book.historyFile = after(book.historyFile);
				else book.list = after(book.list);
			});
			await refused(await rest(app, url));
		});
	}

	for (const write of [
		"create",
		"edit",
		"prepare",
		"resume",
		"stop",
	] as const) {
		test(`a newly required link prevents ${write} before its side effect`, async () => {
			const { task, path } = await prepared();
			const before = app.turns.length;
			const stops = app.stops.length;
			const input =
				write === "resume"
					? await app.book.change(task, { kind: "complete" })
					: task;
			const title = `not created ${task.id}`;
			const routes = {
				create: ["tasks", { title }],
				edit: [
					`tasks/${task.id}`,
					{ version: task.version, change: { kind: "complete" } },
				],
				prepare: [`tasks/${task.id}/sessions`, revision(task)],
				resume: [`${path}/resume`, { ...revision(input), text: "yes" }],
				stop: [`${path}/stop`, { assignmentVersion: task.assignmentVersion }],
			} as const;
			const [url, body] = routes[write];
			onBook((book) => {
				// Metadata reads the body after binding its owner; sessions also await the task.
				if (write === "create" || write === "edit") loseLink();
				else book.get = after(book.get);
			});
			const response = await rest(app, url, post(body));
			expect(await app.book.list({ query: title })).toEqual([]);
			expect(await app.book.get(task.id)).toEqual(input);
			expect(app.stops.length).toBe(stops);
			expect(app.turns.length).toBe(before);
			await refused(response);
		});
	}

	for (const write of ["create", "edit", "prepare"] as const) {
		test(`withholds the private ${write} receipt if the link disappears as the write commits`, async () => {
			const { task } = await prepared();
			onBook((book) => {
				if (write === "create") book.create = after(book.create);
				else book.change = after(book.change);
			});
			const routes = {
				create: ["tasks", { title: "written once" }],
				edit: [
					`tasks/${task.id}`,
					{ version: task.version, change: { kind: "complete" } },
				],
				prepare: [`tasks/${task.id}/sessions`, revision(task)],
			} as const;
			const [url, body] = routes[write];
			const response = await rest(app, url, post(body));
			if (write === "create")
				expect(await app.book.list({ query: "written once" })).toHaveLength(1);
			else
				expect((await app.book.get(task.id))?.version).toBe(task.version + 1);
			await refused(response);
		});
	}
});
