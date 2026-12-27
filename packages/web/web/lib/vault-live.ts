import {
	createContext,
	useContext,
	useEffect,
	useState,
	useSyncExternalStore,
} from "react";
import type { PocketBook } from "./pocket-book.ts";
import type { VaultDesk } from "./vault-uses.ts";

export const VaultContext = createContext<VaultDesk | undefined>(undefined);
const never = () => () => undefined;
export function useVault() {
	const desk = useContext(VaultContext);
	useSyncExternalStore(desk?.changed.subscribe ?? never, () => desk?.revision);
	return desk;
}
/** Subscribe to this task's waiting state without redrawing every row as requests finish. */
export function useTaskConsent(task: string | undefined) {
	const desk = useContext(VaultContext);
	return useSyncExternalStore(
		desk?.changed.subscribe ?? never,
		() =>
			!!task &&
			!!desk?.waiting.some(
				({ use }) => use.work.kind === "task" && use.work.id === task,
			),
	);
}
/** Only a shell with an owner's notebook loads the desk. */
export function useVaultKeeper(book: PocketBook | undefined) {
	const [desk, setDesk] = useState<VaultDesk>();
	useEffect(() => {
		if (!book) return;
		let active = true;
		let opened: VaultDesk | undefined;
		import("./vault-uses.ts").then(({ VaultDesk }) => {
			if (active) {
				opened = new VaultDesk(book);
				setDesk(opened);
			}
		});
		return () => {
			active = false;
			opened?.close();
			setDesk(undefined);
		};
	}, [book]);
	const current = desk?.book === book ? desk : undefined;
	const count = useSyncExternalStore(
		current?.changed.subscribe ?? never,
		() => current?.waiting.length ?? 0,
	);
	return { desk: current, count };
}
