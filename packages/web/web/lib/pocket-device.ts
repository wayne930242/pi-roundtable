// Where a device keeps what the server's notebook has not taken yet. It is private text: another
// login, or none, drops it. Every host loads this file, so the notebook itself stays out of it; how
// the copies are written and read is `pocket-copies.ts`.

const PREFIX = "rt-pocket:";
/** What the Spaces keep, under the same rules. */
export const SPACES = "rt-space:";
export const keyOf = (owner: string, name = "", prefix = PREFIX): string =>
	`${prefix}${encodeURIComponent(owner)}:${name}`;

/** The page's storage, where it has one: it can be off, or full. */
export const local = (): Storage | undefined => {
	try {
		return globalThis.localStorage;
	} catch {
		return undefined;
	}
};

export const keysOf = (storage: Storage): string[] =>
	Array.from({ length: storage.length }, (_, at) => storage.key(at) ?? "");

type Leave = () => Promise<boolean>;
const leaves = new Set<Leave>();
/** What the open notebook, or the Spaces, do before a logout drops their copies: false keeps the person here. */
export function onLogout(next: Leave): () => void {
	leaves.add(next);
	return () => void leaves.delete(next);
}
export async function notesMayGo(): Promise<boolean> {
	for (const leave of [...leaves]) if (!(await leave())) return false;
	return true;
}

const LOGIN = "rt-pocket-login:";
export const loginKey = (owner: string) =>
	`${LOGIN}${encodeURIComponent(owner)}`;
let ended = 0;
let login: { storage: Storage; mark: string | null } | undefined;

/** Two tabs that sign in at once can each find no mark and write one. The last one stands. */
const SETTLE_MS = 250;
let settling: ReturnType<typeof setTimeout> | undefined;
const marked = new Set<(owner: string) => void>();
/** Tells an open notebook who signed in: the mark of that login can be another one than before. */
export function onMark(listener: (owner: string) => void): () => void {
	marked.add(listener);
	return () => void marked.delete(listener);
}

/** The pages of this login share a mark. Removing it needs no room, even on a full device. */
export function signInForNotes(owner: string, storage = local()): void {
	forgetNotes(owner, storage);
	clearTimeout(settling);
	if (!storage) return;
	const key = loginKey(owner);
	const page = { storage, mark: storage.getItem(key) };
	login = page;
	const tell = () => {
		for (const listener of [...marked]) listener(owner);
	};
	if (page.mark === null)
		try {
			storage.setItem(key, crypto.randomUUID());
			page.mark = storage.getItem(key);
		} catch {
			// A full device still has words to read but no safe place to write.
		}
	tell();
	settling = setTimeout(() => {
		const mark = storage.getItem(key);
		if (mark === null || mark === page.mark) return;
		page.mark = mark;
		tell();
	}, SETTLE_MS);
}

/** A page can outlive a logout in another tab, even until the same person signs in again. */
export function noteLogin(owner: string, storage: Storage | undefined) {
	const here = ended;
	const key = loginKey(owner);
	const page = login && login.storage === storage ? login : undefined;
	const mark = page ? page.mark : storage?.getItem(key);
	return (writing = false) =>
		here === ended &&
		!(writing && page && mark === null) &&
		mark === storage?.getItem(key);
}

/** Drops every copy that is not `except`'s, at each sign-in; without one the login is over, and all of them go. */
export function forgetNotes(except?: string, storage = local()): void {
	if (except === undefined) {
		ended += 1;
		clearTimeout(settling);
	}
	if (!storage) return;
	const current = except === undefined ? undefined : loginKey(except);
	// Close the other pages' way back to the device before clearing what they left.
	for (const key of keysOf(storage))
		if (key.startsWith(LOGIN) && key !== current) storage.removeItem(key);
	for (const prefix of [PREFIX, SPACES])
		for (const key of keysOf(storage))
			if (
				key.startsWith(prefix) &&
				!(except !== undefined && key.startsWith(keyOf(except, "", prefix)))
			)
				storage.removeItem(key);
}
