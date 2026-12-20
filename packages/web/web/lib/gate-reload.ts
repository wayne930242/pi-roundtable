import { useLayoutEffect, useRef } from "react";

// Shared with the lazy notification handler, even if the gate mounts first.
export const gateReload = {
	pending: false,
	binding: undefined as Promise<void> | undefined,
};

/** The config can already owe steps before the first socket frame. The page
 * finishing them must reload, not open (and lose) the dialog on its way out. */
export function useGateReload(gated: boolean) {
	const wasGated = useRef(gated);
	useLayoutEffect(() => {
		gateReload.pending ||= gated;
		if (wasGated.current && !gated) {
			const reload = () => window.location.reload();
			if (gateReload.binding) void gateReload.binding.then(reload);
			else reload();
		}
		wasGated.current = gated;
	}, [gated]);
	useLayoutEffect(
		() => () => {
			gateReload.pending = false;
		},
		[],
	);
}
