import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TaskGrant } from "./task-grant.ts";

/** Keep the visible page while refreshing it, never while switching to another resource. */
export function useRead<T>(
	grant: TaskGrant,
	cause: object,
	load: ((signal: AbortSignal) => Promise<T>) | undefined,
	accept: (value: T) => void,
	reject?: () => void,
	/** Told when a reading that is over began, by `performance.now()`, whether it came or failed. */
	ended?: (began: number) => void,
) {
	const [error, setError] = useState(false);
	const invalidate = useRef<() => void>(undefined);
	// An unrelated status burst can outlast a history page. Finish a read for the same
	// resource, then catch up once. Only a different grant or resource cancels it.
	useLayoutEffect(() => {
		setError(false);
		if (!grant.connected || !load) return;
		const controller = new AbortController();
		const live = () => !controller.signal.aborted && grant.active();
		let pending = false;
		let queued = false;
		const run = async () => {
			if (pending) {
				queued = true;
				return;
			}
			pending = true;
			do {
				queued = false;
				const began = performance.now();
				try {
					const value = await load(controller.signal);
					if (!live()) return;
					accept(value);
					setError(false);
				} catch {
					if (!live()) return;
					reject?.();
					setError(true);
				}
				ended?.(began);
			} while (queued);
			pending = false;
		};
		invalidate.current = () => void run();
		return () => {
			invalidate.current = undefined;
			controller.abort();
		};
	}, [grant, load, accept, reject, ended]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: start on a new resource and notify on every invalidation
	useEffect(() => {
		invalidate.current?.();
	}, [grant, load, accept, reject, ended, cause]);
	return error;
}
