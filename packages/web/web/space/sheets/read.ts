import { useEffect, useState } from "react";
import type { SpacesBook } from "../book.ts";

/** What a sheet shows, read while it is open and again with every new `stamp`. */
export function useRead<T>(
	{ server, ended }: SpacesBook,
	path: string,
	open: boolean,
	stamp: string,
	/** Keep a live form mounted while a revision of this same list is in flight. */
	retain?: (answer: T) => boolean,
): { answer: T | undefined; failed: boolean; again(): void } {
	const [read, setRead] = useState<{
		answer?: T;
		failed: boolean;
		stamp?: string;
	}>({
		failed: false,
	});
	const [tries, setTries] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the tries ask for another reading
	useEffect(() => {
		if (!open) return;
		let over = false;
		server.ask<T>(path).then(
			(answer) => {
				if (!over && !ended.aborted) setRead({ answer, failed: false, stamp });
			},
			() => {
				if (!over && !ended.aborted)
					setRead((was) => ({ ...was, failed: true }));
			},
		);
		return () => {
			over = true;
		};
	}, [server, ended, path, open, stamp, tries]);
	return {
		answer:
			read.stamp === stamp || (read.answer && retain?.(read.answer))
				? read.answer
				: undefined,
		failed: read.failed,
		again: () => setTries((n) => n + 1),
	};
}
