import { useMemo } from "react";
import type { ConfigView } from "../../src/api-types.ts";
import type { NavItem } from "../app-chrome.tsx";
import type { IconName } from "../components/icons.tsx";
import { PANE_ICONS, PANE_LABELS } from "../pages/more.tsx";
import { translate as t } from "./messages.ts";
import { GATE_ROUTES } from "./page-routes.ts";
import { sharedOnly } from "./shared-spaces.ts";

/** The pages this host offers a person, in the order the navigation lists them. */
export function useNavItems(
	config: ConfigView,
	hasApp: boolean,
	gated: boolean,
): NavItem[] {
	return useMemo(() => {
		const all: NavItem[] = [
			...config.panes.map((pane) => ({
				pane,
				label: t(PANE_LABELS[pane]),
				icon: PANE_ICONS[pane],
			})),
			// The host's own pages stand beside the panes, under `p/<id>`.
			...(config.pages ?? [])
				.filter((page) => page.place === "main")
				.map((page) => ({
					pane: `p/${page.id}`,
					label: page.label,
					icon: (page.icon ?? "list") as IconName,
				})),
			...(hasApp
				? [
						{
							pane: "settings",
							label: t("Settings"),
							icon: PANE_ICONS.settings,
						},
					]
				: []),
		];
		// Someone a Space is shared with has the place beside his own first page.
		if (sharedOnly(config))
			all.splice(1, 0, { pane: "space", label: t("Spaces"), icon: "space" });
		// While a step is owed only the person's own pages are offered.
		return gated ? all.filter((item) => GATE_ROUTES.has(item.pane)) : all;
	}, [config, hasApp, gated]);
}
