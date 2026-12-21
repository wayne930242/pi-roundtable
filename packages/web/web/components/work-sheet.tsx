import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

type Menu = "entries" | "settings";
interface DrawerMenus {
	current: Menu | undefined;
	show(menu: Menu): void;
	dismiss(): void;
}
const Menus = createContext<DrawerMenus | undefined>(undefined);

function ownsStep(drawerId?: string) {
	const state = window.history.state;
	return !!drawerId && state?.rtSwitcher && state.rtDrawer === drawerId;
}

function historyMenu(drawerId?: string): Menu | undefined {
	if (!ownsStep(drawerId)) return;
	const menu = window.history.state.rtWorkSheet;
	return menu === "entries" || menu === "settings" ? menu : undefined;
}

/** The drawer outlives both the loading footer and the index that replaces it. */
export function DrawerSheets({
	drawerId,
	children,
}: {
	drawerId?: string;
	children: ReactNode;
}) {
	// A swipe mounts the drawer before release commits a new history entry.
	const [current, setCurrent] = useState(() => historyMenu(drawerId));
	const closing = useRef(false);
	function show(menu: Menu) {
		if (closing.current || !ownsStep(drawerId)) return;
		const step = { ...window.history.state, rtWorkSheet: menu };
		// Forward may have reached entries while the rail still has only its footer.
		// A visible trigger replaces that pending sheet rather than stacking two steps.
		if (historyMenu(drawerId)) window.history.replaceState(step, "");
		else window.history.pushState(step, "");
		setCurrent(menu);
	}
	const dismiss = useCallback(() => {
		// The dialog's native close event can follow cancel before Back lands.
		if (closing.current) return;
		if (!current || historyMenu(drawerId) !== current) {
			setCurrent(undefined);
			return;
		}
		closing.current = true;
		window.history.back();
	}, [current, drawerId]);
	useLayoutEffect(() => {
		// Forward can return to a sheet even after Back unmounted its dialog.
		function visit(event: PopStateEvent) {
			if (!ownsStep(drawerId)) return;
			const menu = historyMenu(drawerId);
			if (menu === current) return;
			event.stopImmediatePropagation();
			closing.current = false;
			setCurrent(menu);
		}
		window.addEventListener("popstate", visit, true);
		return () => window.removeEventListener("popstate", visit, true);
	}, [current, drawerId]);
	return <Menus value={{ current, show, dismiss }}>{children}</Menus>;
}

export function useWorkSheet(menu: Menu, available = true) {
	const drawer = useContext(Menus);
	const [local, setLocal] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const open = drawer ? drawer.current === menu : local;
	const previous = useRef(false);
	useLayoutEffect(() => {
		if (drawer && previous.current && !open)
			trigger.current?.focus({ preventScroll: true });
		previous.current = open;
	}, [drawer, open]);
	const closeLocal = useCallback(() => setLocal(false), []);
	const dismiss = drawer?.dismiss ?? closeLocal;
	// A listing refresh can remove the overflow trigger while its sheet is open.
	useLayoutEffect(() => {
		if (!available && open) dismiss();
	}, [available, open, dismiss]);
	return {
		open,
		trigger,
		show: () => (drawer ? drawer.show(menu) : setLocal(true)),
		dismiss,
		nested: !!drawer,
		// On phones the drawer's close callback leaves both layers in one step.
		selected: closeLocal,
	};
}
