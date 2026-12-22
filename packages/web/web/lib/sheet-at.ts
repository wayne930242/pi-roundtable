import {
	type RefObject,
	useCallback,
	useLayoutEffect,
	useState,
} from "react";

/**
 * Whether a sheet of a page is open. The steady shell keeps a page drawn after its address is gone,
 * and a sheet left open there would hold the whole window, so it is open at its address only.
 */
export function useSheetAt(address: string | undefined) {
	const [at, setAt] = useState<{ address: string | undefined }>();
	if (at && at.address !== address) setAt(undefined);
	const set = useCallback(
		(open: boolean) => setAt(open ? { address } : undefined),
		[address],
	);
	return [at !== undefined && at.address === address, set] as const;
}

/**
 * Puts the focus back on what opened a sheet as it goes. A sheet that is taken off the page returns
 * no focus itself, and the next one, which one of its rows opened, would find none to return.
 */
export function useFocusBack(
	opener: RefObject<HTMLElement | null>,
	open: boolean,
) {
	useLayoutEffect(() => {
		if (!open) return;
		// As the sheet is taken off, and before the next one looks for what had the focus.
		return () => opener.current?.focus({ preventScroll: true });
	}, [open, opener]);
}
