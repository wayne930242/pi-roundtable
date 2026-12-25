import type {
	SpaceChanged,
	SpaceNow,
	SpaceShared,
	SpaceShelved,
} from "../../src/api-types.ts";
import { translate as t } from "../lib/messages.ts";
import { currentRoute, navigate } from "../lib/router.ts";
import { toast } from "../lib/toast.ts";
import type { SpacesBook } from "./book.ts";
import { askRefused } from "./builder/wording.ts";
import { refusalText } from "./wording.ts";
import { newId, refusalOf } from "./writes.ts";

// What an owner does with a Space as a whole. Each tells what came of it in a notice, with the way
// back where there is one, for the sheet or the page it was asked on is gone by then.

interface Act<T> {
	space: string;
	method: "POST" | "PUT" | "PATCH" | "DELETE";
	/** Below the Space. */
	path: string;
	body: { requestId: string; name?: string; undo?: string };
	done(answer: T): void;
}

/** The names of several, as the language lists them. */
export const listed = (names: readonly string[]): string =>
	names.reduce((first, next) => t("{first}, {next}", { first, next }));

async function perform<T>(book: SpacesBook, act: Act<T>): Promise<void> {
	const { space, method, path, body } = act;
	try {
		const answer = await book.server.ask<T>(`spaces/${space}/${path}`, {
			method,
			body,
		});
		if (book.ended.aborted) return;
		act.done(answer);
	} catch (failure) {
		if (book.ended.aborted) return;
		const outcome = refusalOf(failure);
		if (outcome.is === "lost") {
			// Asked again it is the very same request, so it is done once.
			toast(
				t("Not sure whether that went through."),
				"danger",
				{ label: t("Ask again"), run: () => void perform(book, act) },
				book.ended,
			);
			return;
		}
		const code: string = outcome.code;
		toast(
			code === "too_many" ? askRefused(code) : refusalText(outcome),
			"danger",
			undefined,
			book.ended,
		);
	}
	book.changed([space]);
}

const tell = (
	book: SpacesBook,
	text: string,
	undo?: () => void,
	until = book.ended,
): void => toast(text, "info", undo && { label: t("Undo"), run: undo }, until);

/** Who sees the Space now. */
const seenNow = ({ people }: SpaceNow): string =>
	people.length
		? t("You and {names} see it now", { names: listed(people) })
		: t("Only you see it now");
/** How it stands on or off the shelf, whatever was asked for. */
function standing(name: string, now: SpaceShelved): string {
	const { archived, paused, going } = now;
	const said = [
		archived
			? t("Archived “{name}”", { name })
			: t("“{name}” is back", { name }),
	];
	if (paused.length) {
		const titles = listed(paused);
		said.push(
			archived
				? t("Paused: {titles}", { titles })
				: t("Still paused: {titles}", { titles }),
		);
	}
	if (going.length)
		said.push(
			t("This still runs by itself: {titles}", { titles: listed(going) }),
		);
	said.push(seenNow(now));
	return said.reduce((first, next) => t("{first}. {next}", { first, next }));
}

interface Named {
	id: string;
	name: string;
}

/** Lets a person see a Space, or no more. */
export function share(
	book: SpacesBook,
	space: string,
	person: Named,
	sees: boolean,
): Promise<void> {
	return perform<SpaceShared>(book, {
		space,
		method: sees ? "PUT" : "DELETE",
		path: `shares/${encodeURIComponent(person.id)}`,
		body: { requestId: newId() },
		done: (now) =>
			tell(
				book,
				seenNow(now),
				// Somebody has done the opposite since: there is nothing of this to undo.
				now.sees === sees
					? () => void share(book, space, person, !sees)
					: undefined,
				book.sharing(space),
			),
	});
}

export function rename(
	book: SpacesBook,
	{ id, name: before }: Named,
	name: string,
): Promise<void> {
	return perform<SpaceChanged>(book, {
		space: id,
		method: "PATCH",
		path: "name",
		body: { requestId: newId(), name },
		done: () =>
			tell(
				book,
				t("It is called “{name}” now", { name }),
				() => void rename(book, { id, name }, before),
			),
	});
}

/** Puts a Space away and goes to the shelf, unless he is somewhere else by then. */
export function archive(book: SpacesBook, space: Named): Promise<void> {
	const { id, name } = space;
	const requestId = newId();
	return perform<SpaceShelved>(book, {
		space: id,
		method: "POST",
		path: "archive",
		body: { requestId },
		done(now) {
			// It is on the shelf again since: he stays where he is, and there is nothing to undo.
			if (!now.archived) return tell(book, standing(name, now));
			const { pane, key } = currentRoute();
			if (pane === "space" && key === id) navigate("space");
			book.putAway(id);
			tell(
				book,
				standing(name, now),
				() => void bringBack(book, space, requestId),
			);
		},
	});
}

/** `undo`, the request that archived it, brings back its shares and schedules as well. */
export function bringBack(
	book: SpacesBook,
	{ id, name }: Named,
	undo?: string,
): Promise<void> {
	return perform<SpaceShelved>(book, {
		space: id,
		method: "POST",
		path: "restore",
		body: { requestId: newId(), ...(undo !== undefined && { undo }) },
		done: (now) => tell(book, standing(name, now)),
	});
}
