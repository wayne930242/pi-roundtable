import { Suspense, useEffect, useState } from "react";
import type { ConfigView } from "../src/api-types.ts";
import { useViewportSize } from "./app-chrome.tsx";
import {
	ActionMenuHost,
	Palette,
	RoomConfirmHost,
	SheetHosts,
} from "./app-pages.ts";
import { Toaster } from "./components/toaster.tsx";
import { WebhookReceipts } from "./components/webhook-receipts.tsx";
import { useSelector } from "./lib/app-store.ts";
import { useConsoleKeys } from "./lib/console-keys.ts";
import { useGateReload } from "./lib/gate-reload.ts";
import { LiveContext, useLiveSource } from "./lib/live.ts";
import { useNavItems } from "./lib/nav-items.ts";
import { taskWorkspace } from "./lib/primary-chat.ts";
import { useRoomsSync } from "./lib/rooms-sync.ts";
import { useRoute } from "./lib/router.ts";
import { openCards, tabTitle, useTabUnread } from "./lib/tab-count.ts";
import { useWorkNavigation } from "./lib/work-return.ts";
import { PageShell } from "./page-shell.tsx";

/** The page once its config is in: what it knows of the visit, the shell that draws it, and what lies over every page. */
export function Console({ config }: { config: ConfigView }) {
	const live = useLiveSource();
	const route = useRoute();
	const app = config.app;
	const hasApp = app !== undefined && config.panes.includes("rooms");
	// The host opens the app on the chat list: no rail and no tab bar, and a back control on the other pages.
	const chats = hasApp && app?.home === "chats";
	// The rest of the home's styles load beside it; the shell's are in the page's stylesheet.
	useEffect(() => {
		if (chats)
			import("./lib/chats-home-style.ts").then((m) =>
				m.installChatsHomeStyle(),
			);
	}, [chats]);
	const [palette, setPalette] = useState(false);
	useViewportSize();

	// The icons a host names for its pages load once one does, and the navigation draws again with them.
	const [, setHostIcons] = useState(false);
	const namesIcon = (config.pages ?? []).some((page) => page.icon);
	useEffect(() => {
		if (namesIcon) import("./lib/host-icons.ts").then(() => setHostIcons(true));
	}, [namesIcon]);

	const forbidden = useSelector((state) => state.forbidden);
	// The steps the person owes: what the socket last said, else what the config said.
	const liveGate = useSelector((state) => state.gate);
	const owed = liveGate ?? config.gate ?? [];
	const gated = owed.length > 0;
	const tasks = taskWorkspace(config);
	const work = useWorkNavigation(
		tasks && !gated && !forbidden,
		route,
		app?.legacyNavigation,
	);
	const listing = useRoomsSync(hasApp, live.version, work?.listing);
	useGateReload(gated);
	const waiting = useSelector(openCards);
	// The notices and unread messages, counted by the tab dot's module (a chunk that loads after the first paint).
	const unread = useTabUnread();
	useEffect(() => {
		import("./lib/tab-dot.ts")
			.then((tab) => tab.startPageTabDot())
			.catch((failure: unknown) =>
				console.warn("the tab icon's dot failed to load", failure),
			);
	}, []);

	useEffect(() => {
		document.title = tabTitle(config.title, waiting + unread);
	}, [waiting, unread, config.title]);

	useConsoleKeys(hasApp, gated, work, () => setPalette((open) => !open));

	const items = useNavItems(config, hasApp, gated);

	return (
		<LiveContext.Provider value={live}>
			<PageShell
				config={config}
				live={live}
				route={route}
				items={items}
				owed={owed}
				forbidden={forbidden}
				work={work}
				listing={listing}
				waiting={waiting}
				openPalette={() => setPalette(true)}
			/>
			<Toaster />
			{tasks && <WebhookReceipts />}
			{hasApp ? (
				<Suspense fallback={null}>
					<ActionMenuHost />
					<SheetHosts />
					<RoomConfirmHost />
					<Palette
						open={palette}
						onClose={() => setPalette(false)}
						pages={items}
					/>
				</Suspense>
			) : null}
		</LiveContext.Provider>
	);
}
