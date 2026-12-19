import { expect, test } from "bun:test";
import type {
	TaskDetailView,
	TasksView,
	TaskWorkSource,
} from "../packages/web/src/api-types.ts";
import type { finalSourceRaces } from "./scheduled-branch-races.ts";

type Fixture = Pick<
	Parameters<typeof finalSourceRaces>[0],
	"host" | "paused" | "http" | "document"
> & {
	branch(source: TaskWorkSource, title: string): Promise<TaskDetailView>;
	schedule(task: TaskDetailView): Promise<string>;
	tick(): Promise<void>;
};

function must<T>(value: T | undefined) {
	if (!value) throw Error("missing draft delivery fixture");
	return value;
}

export function draftReadRaces({
	host,
	paused,
	http,
	document,
	branch,
	schedule,
	tick,
}: Fixture) {
	// Count a successful twin, then switch the account or delete the archive
	// on that exact final authentication. Only the former invalidates the login.
	async function race(path: string, archive: string, tokens: string[]) {
		const app = host();
		let calls = 0;
		app.controls.verify = async () => {
			calls++;
			return undefined;
		};
		try {
			const valid = await http(path);
			const body = await valid.text();
			expect(valid.status).toBe(200);
			for (const token of tokens) expect(body).toContain(token);
			const last = calls;
			expect(last).toBeGreaterThan(1);
			calls = 0;
			app.controls.verify = async () =>
				++calls === last ? "other" : undefined;
			const switched = await http(path);
			expect(switched.status).toBe(404);
			expect(await switched.json()).toEqual({ error: "There is no such API." });
			calls = 0;
			let removed = false;
			app.controls.verify = async () => {
				if (++calls === last) {
					await app.team.remove(archive);
					removed = true;
				}
				return undefined;
			};
			const result = await http(path);
			expect(removed).toBeTrue();
			return result;
		} finally {
			delete app.controls.verify;
		}
	}

	for (const route of [
		"detail",
		"standing",
		"standing/requests",
		"request",
		"todos",
		"completed-todos",
		"campaigns",
		"closings",
		"campaign-history",
		"chain",
	]) {
		test(`draft delivery: withhold ${route} after final archive loss`, async () => {
			const name = `deny${route.replace(/[^a-z]/g, "")}`;
			const { task, cid, key } = await paused(`${name} 🪶`, name);
			const request = must(await host().book.standingSettings?.(task.id)).id;
			let path = `tasks/${task.id}`;
			let tokens: string[];
			if (route === "detail") tokens = [task.id, key, cid, '"history"'];
			else if (route === "chain") {
				const child = await branch(
					{ kind: "task", taskId: task.id, conversationId: cid },
					"dependent draft",
				);
				path = `tasks/${child.id}`;
				tokens = [child.id, task.id, cid];
			} else {
				path +=
					route === "request" ? `/standing/requests/${request}` : `/${route}`;
				tokens =
					route === "standing"
						? [request, document]
						: route.includes("request")
							? [request, task.id]
							: ['"more":false'];
			}
			const res = await race(path, name, tokens);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ error: "There is no such API." });
		});
	}

	async function sourceOf(id: string): Promise<TaskWorkSource> {
		return JSON.parse(must((await host().book.get(id))?.work?.source));
	}
	for (const variant of ["unpaged", "search", "page", "cursor", "admitted"]) {
		test(`draft delivery: ${variant} retains the admitted sibling but no stale link, draft or preview`, async () => {
			const name = `mixed${variant}`;
			const title = `${name} secret`;
			const { task, cid, key } = await paused(title, name);
			const source = await sourceOf(task.id);
			const canary = `${name} preview 🪶`;
			await host().host.seedTaskTurn(host().owner, cid, "private input", {
				ok: true,
				text: canary,
			});
			const child = await branch(
				{ kind: "task", taskId: task.id, conversationId: cid },
				`${name} dependent`,
			);
			const live = await branch(source, `${name} independent`);
			await schedule(live);
			await tick();
			expect((await host().book.get(live.id))?.admittedBranch).toBeTrue();
			if (variant === "admitted") {
				const res = await race(`tasks/${live.id}`, name, [live.id, key]);
				expect(res.status).toBe(200);
				const text = await res.text();
				expect(text).not.toContain(key);
				expect(JSON.parse(text)).toMatchObject({ id: live.id, work: {} });
				return;
			}
			const sibling = await host().book.create({ title: `${name} sibling` });
			let path = `tasks?query=${name}&previews=1`;
			if (variant === "unpaged") path = "tasks";
			if (variant === "page") path += "&limit=8";
			if (variant === "cursor") {
				const leading = await host().book.create({ title: `${name} first` });
				const first = (await (
					await http(`${path}&limit=1`)
				).json()) as TasksView;
				expect(first.tasks.map((t) => t.id)).toEqual([leading.id]);
				path += `&limit=5&cursor=${encodeURIComponent(must(first.cursor))}`;
			}
			const hidden = [task.id, title, key, cid, child.id];
			if (variant !== "unpaged") hidden.push(canary);
			const result = await race(path, name, [...hidden, live.id, sibling.id]);
			expect(result.status).toBe(200);
			const text = await result.text();
			expect(hidden.filter((s) => text.includes(s))).toEqual([]);
			const page: TasksView = JSON.parse(text);
			const matching = page.tasks.filter((t) => t.title.startsWith(name));
			expect(matching.map((t) => t.id)).toEqual([sibling.id, live.id]);
			expect(matching[1]?.work).toEqual({});
			expect(matching[1]?.standingSummary).toBeDefined();
			if (variant === "page" || variant === "cursor") {
				expect(page.more).toBeFalse();
				expect(page.cursor).toBeUndefined();
			}
		});
	}

	test("draft delivery: keep a manual child's brief and an unrelated live draft", async () => {
		const name = "manualproof";
		const { task, key } = await paused("original manual source", name);
		const sibling = await paused("other source", "unrelatedproof");
		const query = "manualsiblings";
		const keep = await branch(await sourceOf(sibling.task.id), query);
		const child = await branch(await sourceOf(task.id), query);
		const { id, version, assignmentVersion } = child;
		expect(
			(
				await http(`tasks/${id}/start`, {
					version,
					assignmentVersion,
					requestId: crypto.randomUUID(),
				})
			).status,
		).toBe(200);
		const result = await race(`tasks?query=${query}`, name, [
			id,
			key,
			keep.id,
			sibling.key,
		]);
		expect(result.status).toBe(200);
		const body = await result.text();
		expect(body).not.toContain(key);
		const page: TasksView = JSON.parse(body);
		expect(page.tasks.map((t) => t.id)).toEqual([id, keep.id]);
		expect(page.tasks[0]?.work?.initial?.document).toBe(child.description);
		expect(page.tasks[1]?.work).toEqual(keep.work);
	});

	for (const phase of ["edit", "receipt"]) {
		test(`draft delivery: withhold the ${phase} without replaying a change`, async () => {
			const name = `late${phase}`;
			const { task } = await paused(name, name);
			const app = host();
			const edit = async () =>
				http(`tasks/${task.id}`, {
					version: must(await app.book.get(task.id)).version,
					change: { kind: "progress", text: crypto.randomUUID() },
				});
			let calls = 0,
				atChange = 0;
			const owner = app.ledger.forOwner;
			app.ledger.forOwner = (speaker) => {
				const book = owner(speaker),
					change = book.change;
				book.change = (...args) => {
					atChange = calls;
					return change(...args);
				};
				return book;
			};
			try {
				app.controls.verify = async () => {
					calls++;
					return undefined;
				};
				expect((await edit()).status).toBe(200);
				const before = must(await app.book.get(task.id)).version;
				const last = phase === "edit" ? atChange : calls;
				expect(last).toBeGreaterThan(1);
				calls = 0;
				let removed = false;
				app.controls.verify = async () => {
					if (++calls === last) {
						await app.team.remove(name);
						removed = true;
					}
					return undefined;
				};
				const result = await edit();
				expect(removed).toBeTrue();
				expect(result.status).toBe(404);
				expect(await result.json()).toEqual({ error: "There is no such API." });
				expect((await app.book.get(task.id))?.version).toBe(
					before + Number(phase === "receipt"),
				);
			} finally {
				app.ledger.forOwner = owner;
				delete app.controls.verify;
			}
		});
	}

	for (const variant of ["list", "plain", "probe", "promote"]) {
		test(`draft delivery: ${variant} uses only readable slots and continuations`, async () => {
			const name = `boundary${variant}`;
			const { task, key } = await paused(`source ${name}`, name);
			const query = `window${variant}`;
			const path = `tasks?query=${query}${variant === "list" ? "" : "&limit=1"}`;
			const source = await sourceOf(task.id);
			if (variant === "plain" || variant === "list") {
				const draft = await branch(source, query);
				const result = await race(path, name, [draft.id, key]);
				expect(result.status).toBe(200);
				const page = (await result.json()) as TasksView;
				expect(page.tasks).toEqual([]);
				expect(page.more).toBe(variant === "list" ? undefined : false);
				expect(page.cursor).toBeUndefined();
				return;
			}
			const make = () => host().book.create({ title: query });
			const tail = variant === "promote" ? await make() : undefined;
			if (!tail) await branch(source, query);
			const sibling = (await (
				await http("tasks", { title: query })
			).json()) as TaskDetailView;
			await schedule(sibling);
			await host().book.changeStandingSchedule?.(sibling.id, 0, "pause");
			if (tail) {
				const draft = await branch(source, query);
				await schedule(draft);
				await host().book.changeStandingSchedule?.(draft.id, 0, "pause");
			}
			const result = await race(path, name, ['"more":true']);
			expect(result.status).toBe(200);
			const page = (await result.json()) as TasksView;
			expect(page.tasks.map((t) => t.id)).toEqual([sibling.id]);
			expect(page.tasks[0]?.standingSummary).toBeDefined();
			expect(page.more).toBe(!!tail);
			if (tail) {
				const next = await http(
					`${path}&cursor=${encodeURIComponent(must(page.cursor))}`,
				);
				const last = (await next.json()) as TasksView;
				expect(last.tasks.map((t) => t.id)).toEqual([tail.id]);
				expect(last.more).toBeFalse();
			} else expect(page.cursor).toBeUndefined();
		});
	}
}
