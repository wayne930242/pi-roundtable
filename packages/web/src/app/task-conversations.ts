import type { SQL } from "bun";
import {
	type AgentServer,
	isHelper,
	type LedgerTask,
	type OpenTaskConversation,
	type Speaker,
	TaskLedgerError,
	type TaskLedgerView,
	type TaskSession,
} from "pi-roundtable";
import type {
	TaskHistoryView,
	TaskSendInput,
	TaskSessionInput,
	TaskSessionReceipt,
	TaskStopInput,
	TaskStopView,
	TaskTurnView,
} from "../api-types.ts";
import { json } from "../http.ts";
import { bodyOf, HttpError, requiredText } from "./api-http.ts";
import { fileResponse, isFileId, safeName } from "./files.ts";
import {
	conflict,
	invalid,
	missing,
	only,
	revision,
	sessionView,
} from "./task-http.ts";

interface Claim {
	owner: Speaker;
	book: TaskLedgerView;
	recheck(): Promise<void>;
}

type SessionAction =
	| ({ action: "start" } & TaskSessionInput)
	| ({ action: "send" | "resume" } & TaskSendInput)
	| ({ action: "stop" } & TaskStopInput);

type Operation = ({ action: "prepare" } & TaskSessionInput) | SessionAction;

function operation(action: string, body: Record<string, unknown>): Operation {
	const assignmentVersion = revision(body.assignmentVersion);
	if (action === "stop") {
		only(body, "assignmentVersion");
		return { action, assignmentVersion };
	}
	const version = revision(body.version);
	if (action === "prepare" || action === "start") {
		only(body, "version", "assignmentVersion");
		return { action, version, assignmentVersion };
	}
	if (action !== "send" && action !== "resume") throw missing();
	only(body, "version", "assignmentVersion", "text");
	const text = requiredText(body, "text");
	if (text.includes("\0") || !text.isWellFormed()) throw invalid();
	return { action, version, assignmentVersion, text };
}

function link(task: LedgerTask, id: string) {
	const session = task.sessions.find(
		(s) => s.conversationId === id && s.taskId === task.id,
	);
	if (!session) throw missing();
	return session;
}

function handoff({ title, description, handoff }: LedgerTask) {
	const fields = [
		["Task", title],
		["Description", description],
		["Handoff summary", handoff],
	] as const;
	const text = fields
		.filter(([, value]) => value.trim())
		.map(([label, value]) => `${label}: ${value}`)
		.join("\n\n");
	if (!text || Buffer.byteLength(text) > 1024 * 1024) throw invalid();
	return text;
}

async function history(
	book: TaskLedgerView,
	session: TaskSession,
	request: Request,
) {
	const query = new URL(request.url).searchParams;
	for (const key of query.keys())
		if ((key !== "limit" && key !== "after") || query.getAll(key).length !== 1)
			throw invalid();
	const limit = query.get("limit");
	const after = query.get("after");
	if ((limit !== null && !/^[1-9]\d?$/.test(limit)) || after === "")
		throw invalid();
	const page = await book.history(session.conversationId, {
		...(limit !== null && { limit: Number(limit) }),
		...(after !== null && { after }),
	});
	if (
		!page ||
		page.session.taskId !== session.taskId ||
		page.session.conversationId !== session.conversationId
	)
		throw missing();
	return json({
		session: sessionView(page.session),
		messages: page.messages.map(({ id, turnId, role, text, at, files }) => ({
			id,
			turnId,
			role,
			text,
			at: at.toISOString(),
			files: files.map(({ id, name, size }) => ({
				id,
				name: safeName(name),
				size,
			})),
		})),
		...(page.next && { next: page.next }),
	} satisfies TaskHistoryView);
}

async function download(
	book: TaskLedgerView,
	session: TaskSession,
	id: string,
) {
	if (!isFileId(id)) throw missing();
	const file = await book.historyFile(session.conversationId, id);
	if (!file) throw missing();
	// Even a browser requesting an image gets a sandboxed attachment, never an app-origin document.
	const response = fileResponse(
		{
			id,
			name: safeName(file.name),
			size: file.data.byteLength,
			type: "application/octet-stream",
		},
		new Blob([new Uint8Array(file.data)]),
	);
	response.headers.set("cache-control", "private, no-store");
	return response;
}

/** The path selects a task and a link in the original owner's book. It never selects a room. */
export class TaskConversations {
	// Do not queue another web turn against a revision that could expire while the first runs.
	// A stop never waits on this guard. Other conversations use their own links.
	readonly #running = new Set<string>();

	constructor(
		private readonly agents: Pick<AgentServer, "team" | "directory">,
		private readonly sql: SQL,
		private readonly origin: string,
	) {}

	async handle(
		request: Request,
		id: string,
		parts: readonly string[],
		claim: Claim,
	): Promise<Response> {
		const [conversationId, action, file] = parts;
		const origin = request.headers.get("origin");
		if ((request.method !== "GET" || origin !== null) && origin !== this.origin)
			throw new HttpError(403, "Foreign origin.");
		const { book, recheck } = claim;
		if (request.method === "GET" && conversationId) {
			await recheck();
			const task = await book.get(id);
			if (!task) throw missing();
			const session = link(task, conversationId);
			let response: Response;
			if (action === "history" && parts.length === 2)
				response = await history(book, session, request);
			else if (action === "files" && file && parts.length === 3)
				response = await download(book, session, file);
			else throw missing();
			await recheck();
			return response;
		}
		const { team } = this.agents;
		const open = team.taskConversation?.bind(team);
		if (request.method !== "POST" || !open) throw missing();
		if (
			parts.length !== 0 &&
			(parts.length !== 2 || !action || action === "prepare")
		)
			throw missing();
		const op = operation(action ?? "prepare", await bodyOf(request));
		await recheck();
		const task = await book.get(id);
		if (!task) throw missing();
		if (
			op.assignmentVersion !== task.assignmentVersion ||
			(op.action !== "stop" && op.version !== task.version)
		)
			throw conflict();
		if (
			op.action === "resume" ? task.status === "open" : task.status !== "open"
		)
			throw conflict();
		if (op.action === "prepare") {
			await recheck();
			const created = await book.change(task, { kind: "newSession" });
			const session = created.sessions.at(-1);
			if (!session) throw missing();
			await recheck();
			return json({
				session: sessionView(session),
				version: created.version,
			} satisfies TaskSessionReceipt);
		}
		if (!conversationId) throw missing();
		const session = link(task, conversationId);
		if (
			session.agent !== task.assignee ||
			session.assignmentVersion !== task.assignmentVersion
		)
			throw conflict();
		if (op.action === "stop") return this.#run(open, claim, task, session, op);
		if (this.#running.has(conversationId)) throw conflict();
		this.#running.add(conversationId);
		try {
			return await this.#run(open, claim, task, session, op);
		} finally {
			this.#running.delete(conversationId);
		}
	}

	async #run(
		open: OpenTaskConversation,
		claim: Claim,
		task: LedgerTask,
		session: TaskSession,
		op: SessionAction,
	) {
		const { book, recheck } = claim;
		const { conversationId } = session;
		let current = task;
		if (op.action === "resume") {
			await recheck();
			await this.#checkClosed(task, claim.owner);
			current = await book.change(task, { kind: "reopen" });
		}
		if (op.action === "start") {
			const page = await book.history(conversationId, { limit: 1 });
			if (page?.messages.length !== 0) throw conflict();
		}
		const live = await book.resolveSession(conversationId);
		if (
			!live ||
			live.taskId !== task.id ||
			live.conversationId !== conversationId ||
			live.assignmentVersion !== session.assignmentVersion ||
			live.agent !== session.agent
		)
			throw conflict();
		const conversation = await this.#execute(() =>
			open(claim.owner, book, conversationId),
		);
		if (
			op.action !== "stop" &&
			(await book.get(task.id))?.version !== current.version
		)
			throw conflict();
		await recheck();
		if (op.action === "stop") {
			const stopped = await this.#execute(() => conversation.stop());
			await recheck();
			return json({ stopped } satisfies TaskStopView);
		}
		const text = op.action === "start" ? handoff(current) : op.text;
		const result = await this.#execute(() =>
			op.action === "start"
				? conversation.handoff(text)
				: conversation.run(text),
		);
		await recheck();
		// Only the history API delivers content. Never serialize a runtime result or error.
		return json({
			session: sessionView(session),
			version: current.version,
			status: result.ok ? "answered" : result.stopped ? "stopped" : "failed",
		} satisfies TaskTurnView);
	}

	/** A closed link never resolves. Reject a removed and recreated definition before the
	 * version-checked reopen, not after changing the task. Only the ledger can grant execution. */
	async #checkClosed(task: LedgerTask, owner: Speaker) {
		const { team, directory } = this.agents;
		const agent = task.assignee ? directory.agent(task.assignee) : undefined;
		if (agent?.status !== "active" || isHelper(agent)) throw conflict();
		const [current] = await this.sql`
			SELECT 1 FROM ledger_tasks t JOIN agents a ON a.guild_id = t.team_id AND a.name = t.assignee
			WHERE t.team_id = ${team.teamId ?? team.guildId} AND t.owner_id = ${owner.principalId}
				AND t.id = ${task.id} AND t.version = ${task.version} AND a.status = 'active'
				AND a.parent IS NULL AND extract(epoch FROM a.created_at)::text = t.assignee_generation`;
		if (!current) throw conflict();
	}

	/** The app normally relays agent errors verbatim. A task must not disclose those details. */
	async #execute<T>(run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (error) {
			if (error instanceof TaskLedgerError) throw error;
			throw missing();
		}
	}
}
