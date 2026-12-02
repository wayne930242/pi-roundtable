import { createHash, timingSafeEqual } from "node:crypto";
import {
	type ClientFrame,
	confinedPath,
	FrameError,
	parseClientFrame,
	RUNNER_PROTOCOL_VERSION,
	type RunnerErrorCode,
	type RunnerRequest,
	type ServerFrame,
} from "../core/runner/protocol.ts";
import { COMMAND_ARGV, commandEnv, runCommand } from "./exec.ts";
import type { FileOpRequest } from "./file-helper.ts";
import { DEFAULT_HELPER, runFileOp } from "./files.ts";
import type { RunnerHost } from "./host.ts";
import { WorkspaceState } from "./state.ts";

export interface RunnerServerOptions {
	/** Where the workspaces live; the protocol's paths are under it. */
	workspaces: string;
	host: RunnerHost;
	/** The per-boot token a hello must carry; without one, reaching the server is the authentication. */
	token?: string;
	now?: () => number;
	/** The file helper's argv; the default runs `file-helper.ts` with this Bun. */
	helper?: readonly string[];
	/** Uids no conversation may run as: the socket directory owner's, who can read the token. */
	reservedUids?: readonly number[];
}

/** Where a connection's frames go. */
export interface ConnectionSink {
	send(frame: ServerFrame): void;
	/** Ends the stream; the server calls it after refusing a hello. */
	close(): void;
}

/** One client's stream, as the transport feeds it. */
export interface Connection {
	/** One parsed JSON frame from the client. */
	receive(value: unknown): void;
	/** The client went away: its requests are aborted. */
	closed(): void;
}

/** A request that cannot be served, answered as an `error` frame. */
class Refused extends Error {
	constructor(
		readonly code: RunnerErrorCode,
		message: string,
	) {
		super(message);
	}
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Waits for `previous`, or refuses as soon as `signal` aborts; leaves no listener or stray rejection behind. */
async function waitUnlessAborted(
	previous: Promise<void>,
	signal: AbortSignal,
): Promise<void> {
	let refuse = () => {};
	const aborted = new Promise<never>((_, reject) => {
		refuse = () => reject(new Refused("aborted", "aborted"));
	});
	if (signal.aborted) refuse();
	else signal.addEventListener("abort", refuse, { once: true });
	try {
		await Promise.race([previous, aborted]);
	} finally {
		signal.removeEventListener("abort", refuse);
		aborted.catch(() => undefined);
	}
}

/**
 * The runner server: serves any number of connections; requests of one conversation run one at
 * a time in arrival order (they all run as its uid, and every command ends by killing that uid's
 * processes), conversations side by side.
 */
export class RunnerServer {
	readonly #queues = new Map<string, Promise<void>>();
	readonly #started: number;

	private constructor(
		private readonly options: RunnerServerOptions,
		private readonly state: WorkspaceState,
	) {
		this.#started = (options.now ?? Date.now)();
	}

	static async open(options: RunnerServerOptions): Promise<RunnerServer> {
		const state = await WorkspaceState.open({
			root: options.workspaces,
			host: options.host,
			now: options.now,
			reservedUids: options.reservedUids,
		});
		return new RunnerServer(options, state);
	}

	connect(sink: ConnectionSink): Connection {
		let phase: "hello" | "open" | "closed" = "hello";
		const inflight = new Map<number, AbortController>();
		const send = (frame: ServerFrame) => {
			if (phase !== "closed") sink.send(frame);
		};
		const refuse = (code: RunnerErrorCode, message: string) => {
			send({ type: "error", code, message });
			phase = "closed";
			for (const controller of inflight.values()) controller.abort();
			sink.close();
		};
		const greet = (value: unknown) => {
			let frame: ClientFrame;
			try {
				frame = parseClientFrame(value);
			} catch (error) {
				return refuse("bad-frame", (error as Error).message);
			}
			if (frame.type !== "hello")
				return refuse("bad-frame", "the first frame must be hello");
			if (frame.version !== RUNNER_PROTOCOL_VERSION)
				return refuse(
					"version",
					`this runner speaks version ${RUNNER_PROTOCOL_VERSION}, not ${frame.version}`,
				);
			const expected = this.options.token;
			if (
				expected !== undefined &&
				(frame.token === undefined ||
					!timingSafeEqual(digest(frame.token), digest(expected)))
			)
				return refuse("auth", "the runner token is missing or wrong");
			phase = "open";
			send({ type: "welcome", version: RUNNER_PROTOCOL_VERSION });
		};
		return {
			receive: (value) => {
				if (phase === "closed") return;
				if (phase === "hello") return greet(value);
				let frame: ClientFrame;
				try {
					frame = parseClientFrame(value);
				} catch (error) {
					const id = (value as { id?: unknown } | null)?.id;
					const message =
						error instanceof FrameError ? error.message : String(error);
					return send(
						typeof id === "number" && Number.isSafeInteger(id) && id > 0
							? { type: "error", id, code: "bad-frame", message }
							: { type: "error", code: "bad-frame", message },
					);
				}
				if (frame.type === "hello")
					return send({
						type: "error",
						code: "bad-frame",
						message: "hello was already said",
					});
				if (frame.type === "abort") return inflight.get(frame.id)?.abort();
				if (inflight.has(frame.id))
					return send({
						type: "error",
						id: frame.id,
						code: "bad-frame",
						message: `request ${frame.id} is still running`,
					});
				const controller = new AbortController();
				inflight.set(frame.id, controller);
				const id = frame.id;
				void this.#serve(frame, controller.signal, send)
					.catch((error: unknown) =>
						send(
							error instanceof Refused
								? {
										type: "error",
										id,
										code: error.code,
										message: error.message,
									}
								: {
										type: "error",
										id,
										code: "failed",
										message: (error as Error).message ?? String(error),
									},
						),
					)
					.finally(() => inflight.delete(id));
			},
			closed: () => {
				phase = "closed";
				for (const controller of inflight.values()) controller.abort();
			},
		};
	}

	/** Runs `task` after every earlier task of `key`; an abort while waiting refuses at once. */
	async #serial<T>(
		key: string,
		signal: AbortSignal | undefined,
		task: () => Promise<T>,
	): Promise<T> {
		const previous = this.#queues.get(key) ?? Promise.resolve();
		let release = () => {};
		const mine = new Promise<void>((resolve) => {
			release = resolve;
		});
		// The next task waits for this one and for everything before it, even if this one was
		// aborted while still waiting.
		const tail = previous.then(() => mine);
		this.#queues.set(key, tail);
		try {
			await (signal ? waitUnlessAborted(previous, signal) : previous);
			if (signal?.aborted) throw new Refused("aborted", "aborted");
			return await task();
		} finally {
			release();
			void tail.then(() => {
				if (this.#queues.get(key) === tail) this.#queues.delete(key);
			});
		}
	}

	async #removeWorkspace(conversation: string): Promise<boolean> {
		const uid = this.state.uidOf(conversation);
		if (uid !== undefined) await this.options.host.killUser(uid);
		return this.state.remove(conversation);
	}

	async #serve(
		request: RunnerRequest,
		signal: AbortSignal,
		send: (frame: ServerFrame) => void,
	): Promise<void> {
		const ok = (result: unknown) =>
			send({ type: "ok", id: request.id, result });
		switch (request.type) {
			case "ping":
				return ok({
					version: RUNNER_PROTOCOL_VERSION,
					uptimeMs: (this.options.now ?? Date.now)() - this.#started,
				});
			case "sweep": {
				const removed: string[] = [];
				for (const id of await this.state.idle(request.keepDays))
					await this.#serial(id, undefined, async () => {
						// Used again while waiting its turn: kept.
						if (!(await this.state.idle(request.keepDays)).includes(id)) return;
						if (await this.#removeWorkspace(id)) removed.push(id);
					});
				return ok({ removed });
			}
			case "remove-workspace":
				return ok({
					removed: await this.#serial(request.conversation, signal, () =>
						this.#removeWorkspace(request.conversation),
					),
				});
			case "exec":
				return this.#serial(request.conversation, signal, async () => {
					const workspace = await this.state.workspace(request.conversation);
					if (confinedPath(workspace.dir, request.cwd) === undefined)
						throw new Refused(
							"outside",
							`${request.cwd} is outside the workspace`,
						);
					const host = this.options.host;
					const result = await runCommand(
						{
							argv: host.asUser(workspace.uid, COMMAND_ARGV),
							script: request.command,
							cwd: request.cwd,
							env: commandEnv(workspace.dir),
							timeoutMs: request.timeoutMs,
							maxOutputBytes: request.maxOutputBytes,
							signal,
							onData: (chunk) =>
								send({
									type: "data",
									id: request.id,
									data: Buffer.from(chunk).toString("base64"),
								}),
						},
						() => host.killUser(workspace.uid),
					);
					send({ type: "exit", id: request.id, ...result });
				});
			default:
				return this.#serial(request.conversation, signal, async () => {
					const workspace = await this.state.workspace(request.conversation);
					if (confinedPath(workspace.dir, request.path) === undefined)
						throw new Refused(
							"outside",
							`${request.path} is outside the workspace`,
						);
					const { type, id: _id, conversation: _c, ...fields } = request;
					const host = this.options.host;
					let reply: Awaited<ReturnType<typeof runFileOp>>;
					try {
						reply = await runFileOp(
							host,
							workspace.uid,
							{ ...fields, op: type, dir: workspace.dir } as FileOpRequest,
							this.options.helper ?? DEFAULT_HELPER,
						);
					} finally {
						// As after a command: nothing the uid started outlives the operation.
						await host.killUser(workspace.uid);
					}
					if (!reply.ok) throw new Refused(reply.code, reply.message);
					ok(reply.result);
				});
		}
	}
}
