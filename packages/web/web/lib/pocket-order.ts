import type { PocketNote } from "../../src/api-types.ts";
import {
	type Place,
	POCKET_ORDERS,
	type PocketOrder,
	titleKey,
} from "../../src/pocket/order.ts";
import { local } from "./pocket-device.ts";
import type { Held } from "./pocket-held.ts";
import type { Words } from "./pocket-merge.ts";

// The order a login chose for its notebook on this device, and where a note stands in it. The
// choice is no text of the person's, so it outlives the login, unlike the copies of the notes.

const keyOf = (owner: string) => `rt-pocket-order:${encodeURIComponent(owner)}`;
/** What the device had no room for, or keeps nothing of: it lasts until the page closes. */
const unkept = new Map<string, PocketOrder>();

export function orderOf(owner: string, storage = local()): PocketOrder {
	const kept = unkept.get(owner) ?? storage?.getItem(keyOf(owner));
	return POCKET_ORDERS.find((one) => one === kept) ?? "edited";
}

export function keepOrder(
	owner: string,
	order: PocketOrder,
	storage = local(),
): void {
	unkept.set(owner, order);
	try {
		if (!storage) return;
		storage.setItem(keyOf(owner), order);
		unkept.delete(owner);
	} catch {
		// It is remembered until the page closes.
	}
}

/** The words of a note are never changed in place, so what they are sorted by is made once. */
const titles = new WeakMap<Words, string>();
function titleOf(words: Words): string {
	const key = titles.get(words) ?? titleKey(words);
	titles.set(words, key);
	return key;
}

const KEYS: Record<PocketOrder, (held: Held) => string> = {
	// What the server does not have yet is newer than all it has: "~" comes after every digit.
	edited: ({ base, at }) => base?.updatedAt ?? `~${at}`,
	created: ({ base, at }) => base?.createdAt ?? `~${at}`,
	title: ({ words }) => titleOf(words),
};
export const placeOf = (order: PocketOrder, held: Held): Place => ({
	pinned: held.words.pinned,
	key: KEYS[order](held),
	id: held.id,
});
/** Where the server has a note it just listed. */
export const listedPlace = (order: PocketOrder, note: PocketNote): Place =>
	placeOf(order, {
		id: note.id,
		at: note.updatedAt,
		words: note,
		archived: note.archivedAt !== null,
		base: note,
	});
