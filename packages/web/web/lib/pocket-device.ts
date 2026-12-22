// Where a device keeps what the server's notebook has not taken yet. It is private text: another
// login, or none, drops it. Every host loads this file, so the notebook itself stays out of it; how
// the copies are written and read is `pocket-copies.ts`.

const PREFIX = "rt-pocket:";
export const keyOf = (owner: string, name = ""): string =>
	`${PREFIX}${encodeURIComponent(owner)}:${name}`;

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

let ended = 0;
/** Counts the logins that ended while the page was open: a page still open keeps nothing after that. */
export const loginsEnded = (): number => ended;

/** Drops every copy that is not `except`'s, at each sign-in; without one the login is over, and all of them go. */
export function forgetNotes(except?: string, storage = local()): void {
	if (except === undefined) ended += 1;
	if (!storage) return;
	const own = except === undefined ? undefined : keyOf(except);
	for (const key of keysOf(storage))
		if (key.startsWith(PREFIX) && !(own && key.startsWith(own)))
			storage.removeItem(key);
}
