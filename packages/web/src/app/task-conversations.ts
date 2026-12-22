import {
	type AgentTeam,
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
	TaskStartInput,
	TaskStopInput,
	TaskStopView,
	TaskTurnView,
} from "../api-types.ts";
import { type ConsolePresentation, message } from "../features.ts";
import { json } from "../http.ts";
import { bodyOf, HttpError, requiredText } from "./api-http.ts";
import { fileResponse, isFileId, safeName } from "./files.ts";
import type { sessionCheck } from "./owner-task.ts";
import {
	conflict,
	invalid,
	missing,
	only,
	revision,
	sessionView,
	type TaskGuard,
	taskUuid,
} from "./task-http.ts";
import { needsSource, type WorkHandoff } from "./work-handoff.ts";

interface Claim extends TaskGuard {
	owner: Speaker;
	book: TaskLedgerView;
	checkSession: ReturnType<typeof sessionCheck>;
	handoffs(pin?: boolean): WorkHandoff;
}

function forSession(claim: Claim, task: LedgerTask, action?: string): Claim {
	if (!task.work) return claim;
	const drafts = claim.handoffs(action !== "files");
	// Stop cancels exactly the original request. It cannot deliver history or start a turn.
	if (action === "stop" || !needsSource(task)) return claim;
	let source: Awaited<ReturnType<WorkHandoff["sessionSource"]>>;
	function recheck(): Promise<void>;
	function recheck<T>(read: () => Promise<T>): Promise<T>;
	async function recheck<T>(read?: () => Promise<T>) {
		const result = await claim.recheck(async () => {
			const value = await read?.();
			source = await drafts.sessionSource(task.id);
			return value;
		});
		if (source) await drafts.confirm(source);
		if (source?.veto() || claim.veto()) throw missing();
		return result;
	}
	return {
		...claim,
		recheck,
		veto: () => claim.veto() || !!source?.veto(),
		checkSession: async (tx) =>
			(await claim.checkSession(tx)) && (!source || (await source.lock(tx))),
	};
}

type SessionAction =
	| ({ action: "start" } & TaskStartInput)
	| ({ action: "send" | "resume" } & TaskSendInput)
	| ({ action: "stop" } & TaskStopInput);

type Operation = ({ action: "prepare" } & TaskSessionInput) | SessionAction;

function operation(action: string, body: Record<string, unknown>): Operation {
	const assignmentVersion = revision(body.assignmentVersion);
	const requestId =
		body.requestId === undefined ? undefined : taskUuid(body.requestId);
	if (action === "stop") {
		only(body, "assignmentVersion", "requestId");
		return { action, assignmentVersion, requestId };
	}
	const version = revision(body.version);
	if (action === "prepare") {
		only(body, "version", "assignmentVersion");
		return { action, version, assignmentVersion };
	}
	if (action === "start") {
		only(body, "version", "assignmentVersion", "requestId");
		return { action, version, assignmentVersion, requestId };
	}
	if (action !== "send" && action !== "resume") throw missing();
	only(body, "version", "assignmentVersion", "text", "requestId");
	const text = requiredText(body, "text");
	if (text.includes("\0") || !text.isWellFormed()) throw invalid();
	return { action, version, assignmentVersion, text, requestId };
}

function link(task: LedgerTask, id: string) {
	const session = task.sessions.find(
		(s) => s.conversationId === id && s.taskId === task.id,
	);
	if (!session) throw missing();
	return session;
}

function handoff(
	{ title, description, handoff }: LedgerTask,
	presentation: ConsolePresentation | undefined,
) {
	const fields = [
		[message(presentation, "Task: "), title],
		[message(presentation, "Description: "), description],
		[message(presentation, "Handoff summary: "), handoff],
	] as const;
	const text = fields
		.filter(([, value]) => value.trim())
		.map(([label, value]) => label + value)
		.join("\n\n");
	if (!text || Buffer.byteLength(text) > 1024 * 1024) throw invalid();
	return text;
}

async function closing(book: TaskLedgerView, session: TaskSession) {
	const { taskId, conversationId, assignmentVersion, agent } = session;
	const record = await book.closing?.(taskId, conversationId);
	if (
		record &&
		(record.taskId !== taskId ||
			record.conversationId !== conversationId ||
			record.assignmentVersion !== assignmentVersion ||
			record.agent !== agent)
	)
		throw missing();
	return record;
}

type TaskHistoryRange = NonNullable<Parameters<TaskLedgerView["history"]>[1]>;
const RANGE = ["after", "before", "latest"] as const;

/** One of `after`, `before` and `latest=1` at most; without them the oldest messages. */
function range(request: Request): TaskHistoryRange {
	const query = new URL(request.url).searchParams;
	const keys = [...query.keys()];
	const from = RANGE.filter((key) => query.has(key));
	const limit = query.get("limit");
	const [key] = from;
	const value = key && query.get(key);
	if (
		new Set(keys).size !== keys.length ||
		keys.length !== from.length + Number(limit !== null) ||
		from.length > 1 ||
		(limit !== null && !/^[1-9]\d?$/.test(limit)) ||
		(key && !value) ||
		(key === "latest" && value !== "1")
	)
		throw invalid();
	return {
		...(limit !== null && { limit: Number(limit) }),
		...(key === "latest" ? { latest: true } : key && { [key]: value }),
	} as TaskHistoryRange;
}

async function history(
	book: TaskLedgerView,
	session: TaskSession,
	request: Request,
) {
	const page = await book.history(session.conversationId, range(request));
	if (
		!page ||
		page.session.taskId !== session.taskId ||
		page.session.conversationId !== session.conversationId ||
		page.session.assignmentVersion !== session.assignmentVersion ||
		page.session.agent !== session.agent
	)
		throw missing();
	return json({
		session: sessionView(page.session),
		requiresReassignment: page.requiresReassignment,
		...((await closing(book, session)) && { campaignClosed: true as const }),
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
		...(page.earlier && { earlier: page.earlier }),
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
		private readonly team: Pick<AgentTeam, "taskConversation">,
		private readonly origin: string,
		private readonly presentation?: ConsolePresentation,
	) {}

	async handle(
		request: Request,
		id: string,
		parts: readonly string[],
		admission: Claim,
		campaign?: "followup" | "again",
	): Promise<Response> {
		const [conversationId, action, file] = parts;
		const origin = request.headers.get("origin");
		if ((request.method !== "GET" || origin !== null) && origin !== this.origin)
			throw new HttpError(403, "Foreign origin.");
		const { book } = admission;
		if (request.method === "GET" && conversationId) {
			await admission.recheck();
			const task = await book.get(id);
			if (!task) throw missing();
			const { recheck } = forSession(admission, task, action);
			if (needsSource(task)) await recheck();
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
		const open = this.team.taskConversation?.bind(this.team);
		if (request.method !== "POST" || !open) throw missing();
		if (
			parts.length !== 0 &&
			(parts.length !== 2 || !action || action === "prepare")
		)
			throw missing();
		const op = operation(action ?? "prepare", await bodyOf(request));
		await admission.recheck();
		const task = await book.get(id);
		if (!task) throw missing();
		const claim = forSession(admission, task, op.action);
		const { recheck } = claim;
		if (task.work) {
			await recheck();
			// Empty history cannot replay a stopped opening or turn an old
			// prepared link into a handoff of mutable standing work.
			if (
				op.action === "start" &&
				(task.standing || task.work.initial?.conversationId === conversationId)
			)
				throw conflict();
		}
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
			const created = await book.change(
				task,
				{ kind: "newSession" },
				needsSource(task)
					? { lock: claim.checkSession, veto: claim.veto }
					: undefined,
			);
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
		const record = await closing(book, session);
		if (campaign) {
			if (op.action !== "send" || !op.requestId || !book.startCampaign)
				throw invalid();
			if (!record) throw missing();
			await recheck();
			if (claim.veto()) throw missing();
			if (campaign === "again") {
				const start = book.startCampaign.bind(book);
				const { text, requestId } = op;
				const result = await this.#execute(() =>
					start(task, {
						from: conversationId,
						text,
						requestId,
						checkSession: claim.checkSession,
						recheck,
						veto: claim.veto,
					}),
				);
				await recheck();
				if (claim.veto()) throw missing();
				return json({
					session: sessionView(result.session),
					version: result.version,
					status: result.status,
				} satisfies TaskTurnView);
			}
		} else if (record) {
			await recheck();
			throw conflict();
		}
		if (this.#running.has(conversationId)) throw conflict();
		const submit = this.team.taskConversation?.withSubmission;
		if (!submit) throw missing();
		const requestId = op.requestId ?? crypto.randomUUID();
		this.#running.add(conversationId);
		try {
			return await submit(
				claim.owner,
				book,
				{
					taskId: task.id,
					conversationId,
					requestId,
					version: task.version,
					resume: op.action === "resume",
					...(!campaign && { requireUnclosed: true as const }),
					checkSession: claim.checkSession,
					recheck,
					veto: claim.veto,
				},
				(version) =>
					this.#run(
						open,
						claim,
						task,
						session,
						{ ...op, requestId },
						version,
						campaign,
					),
			);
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
		admittedVersion = task.version,
		campaign?: "followup",
	) {
		const { book, recheck } = claim;
		const { conversationId } = session;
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
		if (op.action === "stop") {
			await recheck();
			const stop = conversation.stopRequest?.bind(conversation);
			const stopped = stop
				? await this.#execute(() => stop(op.requestId ?? null, claim.veto))
				: false;
			await recheck();
			return json({ stopped } satisfies TaskStopView);
		}
		// Check before queuing and again after any confirmation decision. A metadata
		// reopen preserves the link, but not the revision that admitted this turn.
		const beforeDispatch = async () => {
			const current = await recheck(() => book.get(task.id));
			if (current?.version !== admittedVersion)
				throw new TaskLedgerError("conflict");
		};
		await beforeDispatch();
		const veto = (version: number | undefined) => {
			if (claim.veto()) return true;
			if (version !== admittedVersion) throw new TaskLedgerError("conflict");
			return false;
		};
		const text =
			op.action === "start" ? handoff(task, this.presentation) : op.text;
		const result = await this.#execute<
			Awaited<ReturnType<typeof conversation.run>>
		>(() => {
			if (campaign === "followup") {
				if (!conversation.followup || !op.requestId) throw missing();
				return conversation.followup(text, beforeDispatch, veto, op.requestId);
			}
			return op.action === "start"
				? conversation.handoff(text, beforeDispatch, veto, op.requestId)
				: conversation.run(text, beforeDispatch, veto, op.requestId);
		});
		await recheck();
		// Only the history API delivers content. Never serialize a runtime result or error.
		return json({
			session: sessionView(session),
			version: admittedVersion,
			status: result.ok ? "answered" : result.stopped ? "stopped" : "failed",
			...(op.action !== "start" &&
				!result.ok &&
				result.stopped &&
				result.unsaved === true && { unsaved: true }),
		} satisfies TaskTurnView);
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
