import { useEffect } from "react";
import { store, useSelector } from "./app-store.ts";
import {
	type Approval,
	type WaitingScope,
	waitingIndex,
} from "./approval-index.ts";

/** Detail for an exact tap or open dialog. No substitution when another card replaces it. */
export function useApproval(ref: string | undefined, generation?: string) {
	useEffect(() => (ref ? store.approvals.watch(ref) : undefined), [ref]);
	const index = useSelector((state) => state.approvals);
	const detail = ref ? index?.byRef.get(ref) : undefined;
	return generation === undefined || generation === detail?.generation
		? detail
		: undefined;
}
const NONE: readonly Approval[] = [];
export const useApprovalList = () =>
	useSelector((state) => state.approvals?.open ?? NONE);
export const useWaiting = (scope?: WaitingScope) =>
	useSelector((state) => waitingIndex(state, scope), JSON.stringify(scope));
