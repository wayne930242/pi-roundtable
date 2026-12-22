import { type LazyExoticComponent, lazy } from "react";

/** Any component `lazy` takes. */
type Page = Awaited<ReturnType<Parameters<typeof lazy>[0]>>["default"];

/**
 * A page in a chunk of its own that can be fetched before it is opened. React shows a fallback for
 * a good part of a second even for a module that is already here, as long as it comes in a promise,
 * so a fetched one is handed over at once.
 */
export function warmPage<T extends Page>(
	load: () => Promise<{ default: T }>,
): LazyExoticComponent<T> & { warm(): void } {
	let held: { default: T } | undefined;
	const fetched = () =>
		load().then((module) => {
			held = module;
			return module;
		});
	const ready = {
		// biome-ignore lint/suspicious/noThenProperty: `lazy` takes any thenable, and only one that answers at once does not suspend
		then: (take: (module: typeof held) => void) => take(held),
	};
	return Object.assign(
		// SAFETY: `lazy` calls nothing of what it is given but `then`, with a callback that takes the module.
		lazy(() => (held ? (ready as unknown as Promise<typeof held>) : fetched())),
		{
			// A failed fetch is told by the page itself, once it is opened.
			warm: () => void fetched().catch(() => undefined),
		},
	);
}
