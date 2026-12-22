// The copies a device keeps of notes the server has not taken yet, one entry a note, so two open
// pages never write over each other. They are private text: another login, or none, drops them.

const PREFIX = "rt-pocket:";
const keyOf = (owner: string, id = "") =>
	`${PREFIX}${encodeURIComponent(owner)}:${id}`;

/** The page's storage, where it has one: it can be off, or full. */
const local = (): Storage | undefined => {
	try {
		return globalThis.localStorage;
	} catch {
		return undefined;
	}
};

const keys = (storage: Storage) =>
	Array.from({ length: storage.length }, (_, at) => storage.key(at) ?? "");

type Leave = () => Promise<boolean>;
let leave: Leave | undefined;
/** What the open notebook does before a logout drops its copies: false keeps the person here. */
export function onLogout(next: Leave): () => void {
	leave = next;
	return () => {
		if (leave === next) leave = undefined;
	};
}
export const notesMayGo = async (): Promise<boolean> =>
	(await leave?.()) ?? true;

/** Counts the logins that ended while the page was open: a page still open keeps nothing after that. */
let ended = 0;

/** Drops every copy that is not `except`'s; without one the login is over, and all of them go. */
export function forgetNotes(except?: string, storage = local()): void {
	if (except === undefined) ended += 1;
	if (!storage) return;
	const own = except === undefined ? undefined : keyOf(except);
	for (const key of keys(storage))
		if (key.startsWith(PREFIX) && !(own && key.startsWith(own)))
			storage.removeItem(key);
}

/** One person's copies on this device. */
export class DeviceNotes<T extends { id: string }> {
	/** What this page last wrote or read, so it never removes what another page wrote since. */
	readonly #seen = new Map<string, string>();
	readonly #login = ended;
	constructor(
		private readonly owner: string,
		private readonly storage = local(),
	) {}

	all(): T[] {
		const { storage } = this;
		if (!storage) return [];
		return keys(storage).flatMap((key) => {
			if (!key.startsWith(keyOf(this.owner))) return [];
			const text = storage.getItem(key) ?? "";
			try {
				const note: T = JSON.parse(text);
				this.#seen.set(note.id, text);
				return [note];
			} catch {
				storage.removeItem(key);
				return [];
			}
		});
	}

	/** The notes this device holds a copy of, whichever page wrote it. */
	ids(): string[] {
		const own = keyOf(this.owner);
		return this.storage
			? keys(this.storage).flatMap((key) =>
					key.startsWith(own) ? [key.slice(own.length)] : [],
				)
			: [];
	}

	/** Keeps a copy; false when the device has no room for it. */
	keep(note: T): boolean {
		const text = JSON.stringify(note);
		try {
			if (!this.storage || this.#login !== ended) return false;
			this.storage.setItem(keyOf(this.owner, note.id), text);
			this.#seen.set(note.id, text);
			return true;
		} catch {
			return false;
		}
	}

	drop(id: string): void {
		const { storage } = this;
		const key = keyOf(this.owner, id);
		if (storage && storage.getItem(key) === this.#seen.get(id))
			storage.removeItem(key);
		this.#seen.delete(id);
	}
}
