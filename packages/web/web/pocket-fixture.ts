// The notebook's server in memory, behind the routes the page calls, for the tests of the notebook.
// It can be out of reach, or take a save and lose the answer, as a bad connection does.
import type {
	PocketAct,
	PocketActChange,
	PocketNote,
	PocketSettleInput,
	PocketSuggestion,
	PocketTask,
} from "../src/api-types.ts";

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
	/** The note each page ended with, as it was then, by its cursor. */
	const ends = new Map<string, { order: string; last: PocketNote }>();
	/** What knights did, the oldest first. */
	const acts: PocketActChange[] = [];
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
			kind: "text",
			vault: null,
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
			unable: false,
			suggestions: [],
			changedBy: null,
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
			changedBy: null,
			...fields,
			version: old.version + 1,
			updatedAt: stamp(),
		};
		notes.set(id, next);
		return next;
	};
	const beside = (
		id: string,
		fields: Pick<Fields, "knight" | "looking" | "unable" | "suggestions">,
	): PocketNote => {
		const old = notes.get(id);
		if (!old) throw new Error(`no note ${id}`);
		const next = { ...old, ...fields };
		notes.set(id, next);
		return next;
	};
	/** What a knight does with a note, with the record of it: a `create` without an id makes a new one. */
	const knight = (
		kind: PocketAct["kind"],
		id = "",
		fields: Pick<Fields, PocketAct["fields"][number]> = {},
		{
			agent = "scout",
			caller = null,
			place = "web:agent.scout",
		}: Partial<Pick<PocketAct, "agent" | "caller" | "place">> = {},
	): PocketActChange => {
		const old = notes.get(id);
		const by = { changedBy: agent };
		const note =
			kind === "create"
				? put({ ...fields, ...(id && { id }), ...by })
				: kind === "show" && old
					? old
					: change(id, {
							...fields,
							...by,
							...(kind === "archive" && { archivedAt: stamp() }),
							...(kind === "restore" && { archivedAt: null }),
						});
		const names = (["body", "color", "pinned", "title"] as const).filter(
			(name) => kind === "edit" && old?.[name] !== note[name],
		);
		const texts = (from: PocketNote | undefined) =>
			kind === "edit" && from
				? Object.fromEntries(names.map((name) => [name, from[name]]))
				: null;
		const act: PocketActChange = {
			id: uuid(5001 + acts.length),
			note: note.id,
			kind,
			fields: names,
			agent,
			caller,
			place,
			at: kind === "show" ? stamp() : note.updatedAt,
			fromVersion: old?.version ?? 0,
			toVersion: note.version,
			settled: null,
			before: texts(old),
			after: texts(note),
		};
		acts.push(act);
		return act;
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
		/** The next such request about a note's knight is refused. */
		refuse: undefined as
			| { ask: "knight" | "look" | "take" | "skip"; status: number }
			| undefined,
		/** What another device saves. */
		change,
		acts,
		knight,
		/** What the knight does beside a note: it moves without a new version of it. */
		beside,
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

	/** The suggestions whose paragraph still reads as it did, where it stands now. */
	function standing(suggestions: PocketSuggestion[], body: string) {
		const lines = body.split("\n");
		return suggestions.flatMap((one) => {
			const at = lines.indexOf(one.before);
			return at < 0 ? [] : [{ ...one, at }];
		});
	}

	function knightly(
		method: string,
		note: PocketNote,
		{ agent, version }: Record<string, unknown>,
		action: string | undefined,
		sid: string | undefined,
		decision: string | undefined,
	): Response {
		const { id, knight, suggestions, body } = note;
		if (action === "look") return Response.json(note);
		if (action === "knight") {
			if (method === "DELETE")
				return Response.json(
					beside(id, {
						knight: null,
						looking: false,
						unable: false,
						suggestions: [],
					}),
				);
			return knight && knight !== agent
				? Response.json({ current: note }, { status: 409 })
				: Response.json(beside(id, { knight: String(agent) }));
		}
		const one = suggestions.find((each) => each.id === sid);
		const rest = suggestions.filter((each) => each !== one);
		if (decision === "skip")
			return Response.json(beside(id, { suggestions: rest }));
		const lines = body.split("\n");
		if (!one || version !== note.version || lines[one.at] !== one.before)
			return Response.json({ current: note }, { status: 409 });
		lines[one.at] = one.after;
		change(id, { body: lines.join("\n") });
		return Response.json(beside(id, { suggestions: rest }));
	}

	const listed = ({ before: _b, after: _a, ...act }: PocketActChange) => act;

	/** What knights did: a page of it, one with its texts, or the person's word on some. */
	function deeds(
		method: string,
		id: string | undefined,
		query: URLSearchParams,
		body: Record<string, unknown>,
	): Response {
		const none = () => Response.json({ error: "Not found." }, { status: 404 });
		if (method === "POST") {
			const { ids, as } = body as unknown as PocketSettleInput;
			const named = acts.filter((one) => ids.includes(one.id));
			if (named.length < new Set(ids).size) return none();
			for (const one of named)
				if (as || one.settled === "undone") one.settled = as;
			return Response.json({ acts: named.map(listed) });
		}
		if (id) {
			const act = acts.find((one) => one.id === id);
			return act ? Response.json(act) : none();
		}
		const place = query.get("place");
		const note = query.get("note");
		if (!place && !note)
			return Response.json({ error: "Name a place." }, { status: 400 });
		const limit = Number(query.get("limit") ?? 30);
		const cursor = query.get("cursor");
		const all = acts
			.filter(
				(one) =>
					(!note || one.note === note) &&
					(!place || (one.place ?? "main") === place) &&
					(!cursor || one.id < cursor),
			)
			.reverse();
		const rows = all.slice(0, limit);
		const last = all.length > limit ? rows.at(-1) : undefined;
		return Response.json({ acts: rows.map(listed), next: last?.id ?? null });
	}

	function page(query: URLSearchParams): Response {
		const ids = query.get("ids")?.split(",");
		const task = query.get("task");
		const q = (query.get("q") ?? "").toLowerCase();
		const limit = Number(query.get("limit") ?? 30);
		const order = query.get("order") ?? "edited";
		const cursor = query.get("cursor");
		const after = cursor === null ? undefined : ends.get(cursor);
		if (
			!["edited", "created", "title"].includes(order) ||
			(cursor !== null && after?.order !== order)
		)
			return Response.json({ error: "Bad order." }, { status: 400 });
		const firstWords = ({ title, body }: PocketNote) =>
			(title.trim() || (body.split("\n")[0] ?? "")).toLowerCase();
		const later = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
		const compare = (a: PocketNote, b: PocketNote) =>
			Number(b.pinned) - Number(a.pinned) ||
			(order === "title"
				? later(firstWords(b), firstWords(a)) || later(b.id, a.id)
				: order === "created"
					? later(a.createdAt, b.createdAt)
					: later(a.updatedAt, b.updatedAt));
		const all = [...notes.values()]
			.filter((note) =>
				ids
					? ids.includes(note.id)
					: task
						? note.tasks.some((one) => one.id === task)
						: (note.archivedAt !== null) === (query.get("archived") === "1") &&
							`${note.title}\n${note.body}`.toLowerCase().includes(q),
			)
			.filter((note) => !after || compare(note, after.last) > 0)
			.sort(compare);
		const rows = all.slice(0, limit);
		const last = all.length > limit ? rows.at(-1) : undefined;
		const next = last ? `${order}:${last.id}:${last.version}` : null;
		if (last && next) ends.set(next, { order, last });
		return Response.json({ notes: rows, next });
	}

	function write(
		method: string,
		[id = "", action, sid, decision]: string[],
		query: URLSearchParams,
		body: Record<string, unknown>,
	): Response {
		if (id === "acts") return deeds(method, action, query, body);
		if (method === "GET") return page(query);
		const note = notes.get(id);
		if (["knight", "look", "suggestions"].includes(action ?? "")) {
			if (!note) return Response.json({ error: "Not found." }, { status: 404 });
			const { refuse } = server;
			if (refuse?.ask !== (decision ?? action))
				return knightly(method, note, body, action, sid, decision);
			server.refuse = undefined;
			return Response.json(
				{ error: "The notebook is unavailable." },
				{ status: refuse?.status ?? 500 },
			);
		}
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
			const next = change(id, fields);
			return Response.json(
				beside(id, { suggestions: standing(next.suggestions, next.body) }),
			);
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
