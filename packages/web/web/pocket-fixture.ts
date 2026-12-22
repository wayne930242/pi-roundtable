// The notebook's server in memory, behind the routes the page calls, for the tests of the notebook.
// It can be out of reach, or take a save and lose the answer, as a bad connection does.
import type { PocketNote, PocketTask } from "../src/api-types.ts";

type Fields = Partial<PocketNote>;

export interface PocketCall {
	method: string;
	path: string;
	body: Record<string, unknown>;
}

export function uuid(n: number): string {
	return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

export function pocketServer(seed: Fields[] = []) {
	const notes = new Map<string, PocketNote>();
	/** Which task each request made, so a retry makes no second one. */
	const receipts = new Map<string, { note: string; task: PocketTask }>();
	const calls: PocketCall[] = [];
	let clock = Date.parse("2026-10-12T01:00:00Z");
	let made = 0;
	const stamp = () => {
		clock += 1000;
		return new Date(clock).toISOString().replace("Z", "000Z");
	};
	const put = (fields: Fields = {}): PocketNote => {
		made += 1;
		const at = stamp();
		const note: PocketNote = {
			id: uuid(made),
			version: 1,
			title: "",
			body: "",
			color: "vellum",
			pinned: false,
			archivedAt: null,
			createdAt: at,
			updatedAt: at,
			tasks: [],
			knight: null,
			looking: false,
			suggestions: [],
			...fields,
		};
		notes.set(note.id, note);
		return note;
	};
	const change = (id: string, fields: Fields): PocketNote => {
		const old = notes.get(id);
		if (!old) throw new Error(`no note ${id}`);
		const next = {
			...old,
			...fields,
			version: old.version + 1,
			updatedAt: stamp(),
		};
		notes.set(id, next);
		return next;
	};
	for (const fields of seed) put(fields);

	const server = {
		notes,
		calls,
		/** Requests fail before they arrive. */
		down: false,
		/** How many of the next writes are taken while their answer is lost. */
		lose: 0,
		/** While set, every write waits for it before it is answered. */
		hold: undefined as Promise<void> | undefined,
		put,
		/** What another device saves. */
		change,
		writes: () => calls.filter((call) => call.method !== "GET"),
		/** The answer to a request of the notebook, or none for any other. */
		async answer(
			path: string,
			query: URLSearchParams,
			init?: RequestInit,
		): Promise<Response | undefined> {
			if (!path.startsWith("api/pocket")) return undefined;
			if (server.down) throw new TypeError("offline");
			const method = init?.method ?? "GET";
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			calls.push({ method, path: path.slice("api/".length), body });
			const response = write(method, path.split("/").slice(2), query, body);
			if (method !== "GET") {
				if (server.hold) await server.hold;
				if (server.lose > 0) {
					server.lose -= 1;
					throw new TypeError("the answer was lost");
				}
			}
			return response;
		},
	};

	function page(query: URLSearchParams): Response {
		const ids = query.get("ids")?.split(",");
		const task = query.get("task");
		const q = (query.get("q") ?? "").toLowerCase();
		const limit = Number(query.get("limit") ?? 30);
		const from = Number(query.get("cursor") ?? 0);
		const all = [...notes.values()]
			.filter((note) =>
				ids
					? ids.includes(note.id)
					: task
						? note.tasks.some((one) => one.id === task)
						: (note.archivedAt !== null) === (query.get("archived") === "1") &&
							`${note.title}\n${note.body}`.toLowerCase().includes(q),
			)
			.sort(
				(a, b) =>
					Number(b.pinned) - Number(a.pinned) ||
					(a.updatedAt < b.updatedAt ? 1 : -1),
			);
		const rows = all.slice(from, from + limit);
		return Response.json({
			notes: rows,
			next: from + limit < all.length ? String(from + limit) : null,
		});
	}

	function write(
		method: string,
		[id = "", action]: string[],
		query: URLSearchParams,
		body: Record<string, unknown>,
	): Response {
		if (method === "GET") return page(query);
		const note = notes.get(id);
		if (method === "PUT") return Response.json(note ?? put({ ...body, id }));
		if (id === "from-task")
			return Response.json(
				put({
					title: "From the task",
					body: "What the task says",
					tasks: [
						{
							id: String(body.taskId),
							title: "From the task",
							status: "open",
							assignee: null,
							progress: "",
						},
					],
				}),
			);
		if (!note) return Response.json({ error: "Not found." }, { status: 404 });
		if (method === "PATCH") {
			const { version, ...fields } = body;
			if (version !== note.version)
				return Response.json({ current: note }, { status: 409 });
			return Response.json(change(id, fields));
		}
		if (action === "archive" || action === "restore") {
			const archivedAt = action === "archive" ? stamp() : null;
			return Response.json(
				(note.archivedAt === null) === (action === "restore")
					? note
					: change(id, { archivedAt }),
			);
		}
		if (action !== "task")
			return Response.json({ error: "Not found." }, { status: 404 });
		const key = String(body.requestId);
		const receipt = receipts.get(key) ?? {
			note: id,
			task: {
				id: uuid(900 + receipts.size),
				title: String(body.title),
				status: "open" as const,
				assignee: (body.assignee as string | null) ?? null,
				progress: "",
			},
		};
		if (!receipts.has(key)) {
			receipts.set(key, receipt);
			notes.set(id, { ...note, tasks: [...note.tasks, receipt.task] });
		}
		return Response.json({ note: notes.get(id), task: receipt.task });
	}
	return server;
}
export type PocketServer = ReturnType<typeof pocketServer>;

/** A device's storage that outlives a book, as the browser's does a reload. */
export function deviceStorage(room = Number.POSITIVE_INFINITY): Storage {
	const held = new Map<string, string>();
	return {
		get length() {
			return held.size;
		},
		key: (index) => [...held.keys()][index] ?? null,
		getItem: (key) => held.get(key) ?? null,
		setItem(key, value) {
			if (value.length > room) throw new Error("the storage is full");
			held.set(key, value);
		},
		removeItem: (key) => void held.delete(key),
		clear: () => held.clear(),
	};
}
