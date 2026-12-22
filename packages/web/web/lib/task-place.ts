import { useCallback, useLayoutEffect, useState } from "react";

/** A page of the board: its address, and the task and conversation it shows where they are known. */
export interface Place {
	key: string | undefined;
	task?: string | undefined;
	conversation?: string | undefined;
}

interface Trouble {
	text: string;
	/** The lock of the write that went wrong. */
	at: string;
	/** It says that the task was made before, which the box it was sent from says too. */
	made: boolean;
	/** The page the write belongs to. */
	place: Place;
	/** Where the person has seen it. */
	seen?: Place | undefined;
}

/** The tabs of a task are one page; another conversation of it is another one. */
function stands({ place, seen }: Trouble, here: Place | undefined): boolean {
	if (!here) return false;
	if (here.key === place.key) return true;
	const { task, conversation } = seen ?? place;
	return (
		task !== undefined &&
		task === here.task &&
		(conversation === undefined ||
			here.conversation === undefined ||
			conversation === here.conversation)
	);
}

/**
 * What the last write that went wrong says, on the page it belongs to. It is gone for good once the
 * person has seen it and goes elsewhere. `here` is the page in view, if it is one of the board's.
 */
export function useTrouble(here: Place | undefined) {
	const [trouble, setTrouble] = useState<Trouble>();
	const key = here?.key;
	const task = here?.task;
	const conversation = here?.conversation;
	const away = !here;
	useLayoutEffect(() => {
		if (!trouble) return;
		if (!stands(trouble, away ? undefined : { key, task, conversation })) {
			if (trouble.seen) setTrouble(undefined);
			return;
		}
		// A page can be in view before its task is read.
		const { seen } = trouble;
		const next: Place = {
			key: trouble.place.key,
			task: seen?.task ?? task,
			conversation: seen?.conversation ?? conversation,
		};
		if (
			!seen ||
			seen.task !== next.task ||
			seen.conversation !== next.conversation
		)
			setTrouble({ ...trouble, seen: next });
	}, [trouble, away, key, task, conversation]);
	const say = useCallback(
		(what: Omit<Trouble, "seen">) => setTrouble(what),
		[],
	);
	/** Clears it all, or only what went wrong under one lock. */
	const clear = useCallback(
		(at?: string) =>
			setTrouble((held) =>
				at === undefined || held?.at === at ? undefined : held,
			),
		[],
	);
	/** The write itself opens another page, which takes along what it has to say. */
	const move = useCallback(
		(from: Place, place: Place) =>
			setTrouble((held) =>
				held?.place === from ? { ...held, place, seen: undefined } : held,
			),
		[],
	);
	return {
		trouble: trouble && stands(trouble, here) ? trouble : undefined,
		say,
		clear,
		move,
	};
}
