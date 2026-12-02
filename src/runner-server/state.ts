import {
	chmod,
	lstat,
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { isConversationId } from "../core/runner/protocol.ts";
import { type RunnerHost, runQuiet } from "./host.ts";

/** The first uid a conversation gets; uids count up from it and are never handed out twice. */
export const FIRST_UID = 20_000;

const DAY_MS = 24 * 60 * 60 * 1000;
/** A use refreshes the stored time only when it moved this much, so not every call writes the file. */
const TOUCH_MS = 60_000;

interface Entry {
	uid: number;
	lastUsedMs: number;
}

interface StateFile {
	version: 1;
	nextUid: number;
	conversations: Record<string, Entry>;
}

export interface Workspace {
	uid: number;
	dir: string;
	scratch: string;
}

function parseState(text: string, file: string): StateFile {
	const fail = (): never => {
		throw new Error(
			`${file} is not the runner's state file; move it away to start over (every workspace then gets a new uid)`,
		);
	};
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return fail();
	}
	const state = value as Partial<StateFile>;
	if (
		state?.version !== 1 ||
		!Number.isInteger(state.nextUid) ||
		typeof state.conversations !== "object" ||
		state.conversations === null
	)
		fail();
	for (const [id, entry] of Object.entries(
		state.conversations as Record<string, Partial<Entry>>,
	))
		if (
			!isConversationId(id) ||
			!Number.isInteger(entry?.uid) ||
			typeof entry?.lastUsedMs !== "number"
		)
			fail();
	return state as StateFile;
}

/**
 * The conversations' uids and last uses, in `<root>/.state/uids.json` (root only), and their
 * directories `<root>/<conversation>`, each 0700 and owned by its uid. The root is 0711, so a uid
 * reaches its own directory but cannot list the others. One server process owns the state; its
 * writes are serialized and atomic (a temp file renamed over the old one).
 */
export class WorkspaceState {
	#writing: Promise<void> = Promise.resolve();

	private constructor(
		readonly root: string,
		private readonly host: RunnerHost,
		private readonly now: () => number,
		private readonly file: string,
		private state: StateFile,
	) {}

	static async open(options: {
		root: string;
		host: RunnerHost;
		now?: () => number;
	}): Promise<WorkspaceState> {
		const { root, host } = options;
		await mkdir(root, { recursive: true });
		await chmod(root, 0o711);
		const stateDir = join(root, ".state");
		await mkdir(stateDir, { recursive: true, mode: 0o700 });
		await chmod(stateDir, 0o700);
		const file = join(stateDir, "uids.json");
		const text = await readFile(file, "utf8").catch((error) => {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw error;
		});
		const state =
			text === undefined
				? { version: 1 as const, nextUid: FIRST_UID, conversations: {} }
				: parseState(text, file);
		const opened = new WorkspaceState(
			root,
			host,
			options.now ?? Date.now,
			file,
			state,
		);
		if (text === undefined) await opened.#save();
		return opened;
	}

	#save(): Promise<void> {
		const snapshot = `${JSON.stringify(this.state)}\n`;
		const write = this.#writing.then(async () => {
			const temp = `${this.file}.tmp`;
			await writeFile(temp, snapshot, { mode: 0o600 });
			await chmod(temp, 0o600);
			await rename(temp, this.file);
		});
		this.#writing = write.catch(() => undefined);
		return write;
	}

	/** The conversation's uid, if it has one. */
	uidOf(conversation: string): number | undefined {
		return this.state.conversations[conversation]?.uid;
	}

	/** The conversation's workspace, made on first use, its last use set to now. */
	async workspace(conversation: string): Promise<Workspace> {
		if (!isConversationId(conversation))
			throw new Error(`${conversation} is not a conversation id`);
		const now = this.now();
		let entry = this.state.conversations[conversation];
		let changed = false;
		if (entry === undefined) {
			entry = { uid: this.state.nextUid, lastUsedMs: now };
			this.state.nextUid += 1;
			this.state.conversations[conversation] = entry;
			changed = true;
		} else if (Math.abs(now - entry.lastUsedMs) >= TOUCH_MS) {
			entry.lastUsedMs = now;
			changed = true;
		}
		if (changed) await this.#save();
		const dir = join(this.root, conversation);
		const scratch = join(dir, ".tmp");
		await this.#ensure(entry.uid, dir, scratch);
		return { uid: entry.uid, dir, scratch };
	}

	async #ensure(uid: number, dir: string, scratch: string): Promise<void> {
		const info = await lstat(dir).catch(() => undefined);
		if (info === undefined) {
			// Made by root inside the root-owned 0711 root and handed over only once complete, so
			// no uid can place a symlink in it before the chown.
			await mkdir(dir, { mode: 0o700 });
			await mkdir(scratch, { mode: 0o700 });
			await chmod(dir, 0o700);
			await chmod(scratch, 0o700);
			await this.host.chown(scratch, uid);
			await this.host.chown(dir, uid);
			return;
		}
		if (!info.isDirectory() || info.isSymbolicLink())
			throw new Error(`${dir} is not a directory`);
		// Inside the uid's own directory root touches nothing; a missing scratch dir is made as the uid.
		if ((await lstat(scratch).catch(() => undefined)) === undefined)
			await runQuiet(
				this.host.asUser(uid, ["mkdir", "-p", "-m", "700", scratch]),
			);
	}

	/**
	 * Conversations idle for `keepDays` or longer: by their last use, or, for a directory the state
	 * does not know, by its modification time.
	 */
	async idle(keepDays: number): Promise<string[]> {
		const cutoff = this.now() - keepDays * DAY_MS;
		const known = Object.entries(this.state.conversations)
			.filter(([, entry]) => entry.lastUsedMs <= cutoff)
			.map(([id]) => id);
		const strays: string[] = [];
		for (const entry of await readdir(this.root, { withFileTypes: true })) {
			if (
				!isConversationId(entry.name) ||
				this.state.conversations[entry.name] !== undefined
			)
				continue;
			const info = await lstat(join(this.root, entry.name)).catch(
				() => undefined,
			);
			if (info !== undefined && info.mtimeMs <= cutoff) strays.push(entry.name);
		}
		return [...known, ...strays];
	}

	/**
	 * Removes the conversation's directory and forgets its uid (which is never reused). The caller
	 * has its processes killed first. False when there was nothing to remove.
	 */
	async remove(conversation: string): Promise<boolean> {
		if (!isConversationId(conversation)) return false;
		const dir = join(this.root, conversation);
		const existed = (await lstat(dir).catch(() => undefined)) !== undefined;
		// rm does not follow symlinks, so nothing outside the directory is touched.
		await rm(dir, { recursive: true, force: true });
		const known = this.state.conversations[conversation] !== undefined;
		if (known) {
			delete this.state.conversations[conversation];
			await this.#save();
		}
		return existed || known;
	}
}
