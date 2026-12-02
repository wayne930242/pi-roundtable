import {
	type AccessMode,
	encodeFrame,
	FrameError,
	FrameReader,
	parseServerFrame,
	RUNNER_PROTOCOL_VERSION,
	type RunnerRequest,
	type RunnerResults,
	type RunnerStat,
	type ServerFrame,
} from "./protocol.ts";
import {
	type RunnerCommand,
	RunnerError,
	type RunnerExit,
	type RunnerPort,
} from "./runner-port.ts";

/** A byte stream to the runner server, as a driver opens it. */
export interface RunnerStream {
	write(text: string): void;
	end(): void;
	onData(listener: (chunk: Uint8Array) => void): void;
	/** Called once, when the stream ends or fails, with what is known of why. */
	onClose(listener: (reason?: string) => void): void;
}

/** How a host reaches its runner server. */
export interface RunnerDriver {
	/** What the driver reaches, for logs and `roundtable doctor`: the image or the socket. */
	readonly target: string;
	/**
	 * Opens a new stream and gives the token its hello carries, if any. `fresh` asks again for a
	 * token that may have changed, after the runner refused the last one.
	 */
	connect(fresh: boolean): Promise<{ stream: RunnerStream; token?: string }>;
}

/** How long a new stream may take to be welcomed. */
const HELLO_TIMEOUT_MS = 30_000;

const unreachable = (detail: string) =>
	new RunnerError("unreachable", `the runner is not reachable: ${detail}`);

/** A request in flight: the frames that answer it go to `frame`, a broken stream to `fail`. */
interface Pending {
	frame(frame: ServerFrame): void;
	fail(error: RunnerError): void;
}

/** One open stream, welcomed by the server. */
class Connection {
	readonly #stream: RunnerStream;
	readonly #pending = new Map<number, Pending>();
	readonly #reader = new FrameReader();
	#nextId = 1;
	#closed: RunnerError | undefined;
	#greeted: Pending | undefined;

	constructor(stream: RunnerStream) {
		this.#stream = stream;
		stream.onData((chunk) => {
			try {
				for (const value of this.#reader.push(chunk))
					this.#receive(parseServerFrame(value));
			} catch (error) {
				const message =
					error instanceof FrameError ? error.message : String(error);
				this.#close(`the runner sent a bad frame (${message})`);
				stream.end();
			}
		});
		stream.onClose((reason) =>
			this.#close(reason ?? "the runner closed the connection"),
		);
	}

	get closed(): boolean {
		return this.#closed !== undefined;
	}

	/** Says hello and waits for the welcome; rejects with the runner's refusal or a broken stream. */
	hello(token: string | undefined): Promise<void> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#close("the runner did not answer the hello");
				this.#stream.end();
			}, HELLO_TIMEOUT_MS);
			this.#greeted = {
				frame: (frame) => {
					clearTimeout(timer);
					this.#greeted = undefined;
					if (frame.type === "welcome") return resolve();
					if (frame.type === "error")
						return reject(new RunnerError(frame.code, frame.message));
					reject(
						unreachable(`the runner answered the hello with ${frame.type}`),
					);
				},
				fail: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			};
			this.#send({
				type: "hello",
				version: RUNNER_PROTOCOL_VERSION,
				...(token === undefined ? {} : { token }),
			});
		});
	}

	/** Sends a request built for its id; `pending` hears every frame that answers it. */
	request(build: (id: number) => RunnerRequest, pending: Pending): number {
		if (this.#closed) throw this.#closed;
		const id = this.#nextId++;
		this.#pending.set(id, pending);
		try {
			this.#send(build(id));
		} catch (error) {
			this.#pending.delete(id);
			throw error instanceof RunnerError
				? error
				: new RunnerError("failed", (error as Error).message);
		}
		return id;
	}

	/** The request is answered: no more frames go to it. */
	done(id: number): void {
		this.#pending.delete(id);
	}

	abort(id: number): void {
		if (!this.#closed && this.#pending.has(id))
			this.#send({ type: "abort", id });
	}

	end(): void {
		this.#close("the host closed the runner client");
		this.#stream.end();
	}

	#send(frame: object): void {
		this.#stream.write(encodeFrame(frame));
	}

	#receive(frame: ServerFrame): void {
		if (this.#greeted) {
			this.#greeted.frame(frame);
			return;
		}
		if (!("id" in frame) || frame.id === undefined) {
			// An error for no request: the server gave up on the stream.
			const message = frame.type === "error" ? frame.message : frame.type;
			this.#close(`the runner ended the connection (${message})`);
			this.#stream.end();
			return;
		}
		this.#pending.get(frame.id)?.frame(frame);
	}

	#close(reason: string): void {
		if (this.#closed) return;
		const error = unreachable(reason);
		this.#closed = error;
		this.#greeted?.fail(error);
		this.#greeted = undefined;
		for (const pending of this.#pending.values()) pending.fail(error);
		this.#pending.clear();
	}
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function checkStat(value: unknown): RunnerStat {
	if (
		!isObject(value) ||
		(value.kind !== "file" &&
			value.kind !== "directory" &&
			value.kind !== "other") ||
		typeof value.size !== "number" ||
		typeof value.mtimeMs !== "number" ||
		typeof value.path !== "string"
	)
		throw new RunnerError("failed", "the runner answered stat with no stat");
	return value as unknown as RunnerStat;
}

function field<T>(
	value: unknown,
	key: string,
	is: (item: unknown) => item is T,
	what: string,
): T {
	const item = isObject(value) ? value[key] : undefined;
	if (!is(item))
		throw new RunnerError(
			"failed",
			`the runner answered ${what} without ${key}`,
		);
	return item;
}

const isString = (item: unknown): item is string => typeof item === "string";

/**
 * The runner protocol's client: one stream at a time, opened on the first call and again after it
 * breaks, with any number of requests in flight on it. A call made while no runner answers fails
 * with a `RunnerError` of code `unreachable`; the next call tries again.
 */
export class RunnerClient implements RunnerPort {
	readonly #driver: RunnerDriver;
	#open: Promise<Connection> | undefined;
	#ended = false;

	constructor(driver: RunnerDriver) {
		this.#driver = driver;
	}

	get target(): string {
		return this.#driver.target;
	}

	/** Closes the stream; a later call opens a new one. */
	close(): void {
		const open = this.#open;
		this.#open = undefined;
		void open?.then((connection) => connection.end()).catch(() => undefined);
	}

	/** Closes the stream for good: every later call fails. */
	end(): void {
		this.#ended = true;
		this.close();
	}

	async #connection(): Promise<Connection> {
		if (this.#ended) throw unreachable("the host is stopping");
		const current = this.#open;
		if (current) {
			const connection = await current.catch(() => undefined);
			if (connection && !connection.closed) return connection;
			if (this.#open === current) this.#open = undefined;
		}
		const opening = this.#handshake(false).catch((error: unknown) =>
			error instanceof RunnerError && error.code === "auth"
				? this.#handshake(true)
				: Promise.reject(error),
		);
		this.#open = opening;
		opening.catch(() => {
			if (this.#open === opening) this.#open = undefined;
		});
		return opening;
	}

	async #handshake(fresh: boolean): Promise<Connection> {
		let link: Awaited<ReturnType<RunnerDriver["connect"]>>;
		try {
			link = await this.#driver.connect(fresh);
		} catch (error) {
			throw error instanceof RunnerError
				? error
				: unreachable((error as Error).message ?? String(error));
		}
		const connection = new Connection(link.stream);
		try {
			await connection.hello(link.token);
		} catch (error) {
			connection.end();
			throw error;
		}
		return connection;
	}

	/** Sends a request and resolves with its `ok` result. */
	async #call(build: (id: number) => RunnerRequest): Promise<unknown> {
		const connection = await this.#connection();
		return new Promise((resolve, reject) => {
			const id = connection.request(build, {
				frame: (frame) => {
					connection.done(id);
					if (frame.type === "ok") resolve(frame.result);
					else if (frame.type === "error")
						reject(new RunnerError(frame.code, frame.message));
					else
						reject(
							new RunnerError("failed", `the runner answered ${frame.type}`),
						);
				},
				fail: reject,
			});
		});
	}

	async exec(command: RunnerCommand): Promise<RunnerExit> {
		const { signal } = command;
		if (signal?.aborted) throw new RunnerError("aborted", "aborted");
		const connection = await this.#connection();
		return new Promise((resolve, reject) => {
			let id = 0;
			const abort = () => connection.abort(id);
			const finish = () => {
				connection.done(id);
				signal?.removeEventListener("abort", abort);
			};
			id = connection.request(
				(requestId) => ({
					type: "exec",
					id: requestId,
					conversation: command.conversation,
					command: command.command,
					cwd: command.cwd,
					timeoutMs: command.timeoutMs,
					maxOutputBytes: command.maxOutputBytes,
				}),
				{
					frame: (frame) => {
						if (frame.type === "data")
							return command.onData(Buffer.from(frame.data, "base64"));
						finish();
						if (frame.type === "exit")
							resolve({
								code: frame.code,
								cut: frame.cut,
								timedOut: frame.timedOut,
							});
						else if (frame.type === "error")
							reject(new RunnerError(frame.code, frame.message));
						else
							reject(
								new RunnerError("failed", `the runner answered ${frame.type}`),
							);
					},
					fail: (error) => {
						finish();
						reject(error);
					},
				},
			);
			signal?.addEventListener("abort", abort, { once: true });
		});
	}

	async read(
		conversation: string,
		path: string,
		maxBytes: number,
	): Promise<Buffer> {
		const result = await this.#call((id) => ({
			type: "read",
			id,
			conversation,
			path,
			maxBytes,
		}));
		return Buffer.from(field(result, "data", isString, "read"), "base64");
	}

	async write(
		conversation: string,
		path: string,
		data: Uint8Array,
		maxBytes: number,
	): Promise<void> {
		if (data.byteLength > maxBytes)
			throw new RunnerError(
				"too-large",
				`the content is over ${maxBytes} bytes`,
			);
		await this.#call((id) => ({
			type: "write",
			id,
			conversation,
			path,
			data: Buffer.from(data).toString("base64"),
			maxBytes,
		}));
	}

	async mkdir(conversation: string, path: string): Promise<void> {
		await this.#call((id) => ({ type: "mkdir", id, conversation, path }));
	}

	async access(
		conversation: string,
		path: string,
		mode: AccessMode,
	): Promise<void> {
		await this.#call((id) => ({
			type: "access",
			id,
			conversation,
			path,
			mode,
		}));
	}

	async stat(conversation: string, path: string): Promise<RunnerStat> {
		return checkStat(
			await this.#call((id) => ({ type: "stat", id, conversation, path })),
		);
	}

	async detectImage(
		conversation: string,
		path: string,
	): Promise<string | null> {
		const result = await this.#call((id) => ({
			type: "detect-image",
			id,
			conversation,
			path,
		}));
		const mimeType = isObject(result) ? result.mimeType : undefined;
		return typeof mimeType === "string" ? mimeType : null;
	}

	async removeWorkspace(conversation: string): Promise<boolean> {
		const result = await this.#call((id) => ({
			type: "remove-workspace",
			id,
			conversation,
		}));
		return isObject(result) && result.removed === true;
	}

	async sweep(keepDays: number): Promise<string[]> {
		const result = await this.#call((id) => ({ type: "sweep", id, keepDays }));
		const removed = isObject(result) ? result.removed : undefined;
		return Array.isArray(removed) ? removed.filter(isString) : [];
	}

	async ping(): Promise<RunnerResults["ping"]> {
		const result = await this.#call((id) => ({ type: "ping", id }));
		if (
			!isObject(result) ||
			typeof result.version !== "number" ||
			typeof result.uptimeMs !== "number"
		)
			throw new RunnerError(
				"failed",
				"the runner answered ping without its version",
			);
		return { version: result.version, uptimeMs: result.uptimeMs };
	}
}
