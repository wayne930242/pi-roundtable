import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiFailure, taskRequest } from "./api.ts";
import { store, useSelector } from "./app-store.ts";
import { translate as t } from "./messages.ts";

/** A grant ends at unmount or the next ready frame. A delayed allocation must not start a second request then. */
export function useGrant(owner: string) {
	const { connects, connected } = useSelector((state) => ({
		connects: state.connects,
		connected: state.connection === "open",
	}));
	const scope = useRef<AbortController>(undefined);
	const [denied, setDenied] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: abort in-flight writes at every transport boundary, even for the same owner
	useLayoutEffect(() => {
		if (denied) return;
		const controller = new AbortController();
		scope.current = controller;
		return () => controller.abort();
	}, [denied, connects, connected]);
	const grant = useMemo(() => {
		const active = () => {
			const state = store.getState();
			return (
				!!scope.current &&
				!scope.current.signal.aborted &&
				state.principal?.id === owner &&
				state.connects === connects &&
				state.connection === "open" &&
				!state.forbidden &&
				!state.gate?.length
			);
		};
		async function access<T>(
			path: string,
			signal?: AbortSignal,
			body?: unknown,
			method: "POST" | "DELETE" = "POST",
		) {
			if (!active()) throw new ApiFailure(t("Task unavailable."));
			try {
				const response = await taskRequest<T>(owner, path, {
					signal: signal ?? scope.current?.signal,
					...((body !== undefined || method === "DELETE") && {
						method,
						...(body !== undefined && { body: JSON.stringify(body) }),
					}),
				});
				if (!active() || signal?.aborted || !response)
					throw new ApiFailure(t("Task unavailable."));
				return response;
			} catch (error) {
				if (
					active() &&
					!signal?.aborted &&
					error instanceof ApiFailure &&
					(error.status === 401 ||
						error.status === 403 ||
						(error.status === 404 &&
							path.startsWith("tasks?") &&
							!path.includes("&cursor=")))
				) {
					scope.current?.abort();
					setDenied(true);
				}
				throw error;
			}
		}
		return { active, connected, access, connects };
	}, [owner, connects, connected]);
	return { grant, denied };
}
export type TaskGrant = ReturnType<typeof useGrant>["grant"];
