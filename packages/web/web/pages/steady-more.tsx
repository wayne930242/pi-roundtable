import type { NavItem } from "../app-chrome.tsx";
import { Icon, type IconName } from "../components/icons.tsx";
import { useKnights } from "../components/knight-picker.tsx";
import { api } from "../lib/api.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { moreLabel } from "../lib/more-label.ts";
import { useShown } from "../lib/pane.ts";
import { hrefFor } from "../lib/router.ts";
import { openTeamSheet } from "../lib/team-sheet.ts";
import { useFetched } from "../lib/use-fetched.ts";
import { useWorkVisit } from "../lib/work-return.ts";

function ScheduleCount() {
	const { data } = useFetched(() => api.schedules(), "more:schedules");
	return data ? (
		<small>
			{data.schedules.length === 1
				? t("{count} schedule", { count: 1 })
				: t("{count} schedules", { count: data.schedules.length })}
		</small>
	) : null;
}

const alternatives: IconName[] = [
	"list",
	"openForm",
	"chain",
	"board",
	"bell",
	"file",
	"home",
	"system",
	"timer",
	"branch",
];

export default function SteadyMorePage() {
	const { app, pages } = useConfig();
	const shown = useShown();
	const items = useWorkVisit()?.items ?? [];
	const knights = useKnights();
	const chats = app?.home === "chats";
	const available = new Map(items.map((item) => [item.pane, item]));
	for (const page of pages ?? [])
		if (page.place === "settings") {
			const pane = `p/${page.id}`;
			available.set(pane, {
				pane,
				label: page.label,
				icon: page.icon ?? "list",
			});
		}
	const add = (pane: string, icon: IconName, label = moreLabel(pane, "")) =>
		available.set(pane, { pane, label, icon });
	add("more/roster", "shield");
	add("new-knight", "plus", t("New knight"));
	add("more/groups", "table");
	if (chats) {
		add("arrange", "branch", t("Folders and order"));
		add("hidden", "archive", t("Hidden and archived"));
	} else add("more/archive", "archive");
	const labels = new Set<string>();
	const icons = new Set<IconName>();
	const row = ({ pane, label, icon }: NavItem) => {
		const name = moreLabel(pane, label);
		let unique = name;
		for (let n = 2; labels.has(unique); n++) unique = `${name} (${n})`;
		labels.add(unique);
		let symbol: IconName =
			pane === "workspace" ? "folder" : pane === "presets" ? "sparkle" : icon;
		if (icons.has(symbol))
			symbol = alternatives.find((one) => !icons.has(one)) ?? symbol;
		icons.add(symbol);
		const content = (
			<>
				<Icon name={symbol} size={18} />
				<span>{unique}</span>
				{pane === "schedules" && shown && <ScheduleCount />}
				{pane === "more/roster" && (
					<small>
						{knights.length === 1
							? t("{count} knight", { count: 1 })
							: t("{count} knights", { count: knights.length })}
					</small>
				)}
			</>
		);
		return pane === "new-knight" ? (
			<button
				key={pane}
				type="button"
				onClick={() => openTeamSheet({ kind: "new-agent" })}
			>
				{content}
			</button>
		) : (
			<a key={pane} href={hrefFor(pane)}>
				{content}
			</a>
		);
	};
	const group = (heading: string, panes: string[]) => {
		const rows = panes.flatMap((pane) => {
			const item = available.get(pane);
			available.delete(pane);
			return item ? [row(item)] : [];
		});
		return rows.length ? (
			<section>
				{heading && <h2>{heading}</h2>}
				<div className="more-rows">{rows}</div>
			</section>
		) : null;
	};
	available.delete("rooms");
	available.delete("table");
	return (
		<div className="steady-more">
			<header className="steady-head">
				<h1>{t("More")}</h1>
			</header>
			<div className="steady-body">
				<nav aria-label={t("Panes")}>
					{group("", ["workspace", "schedules"])}
					{group(t("Knights"), [
						"more/roster",
						"presets",
						"skills",
						"notes",
						"new-knight",
						"more/groups",
						"arrange",
					])}
					{group(t("External connections"), ["webhooks", "connectors"])}
					{group(t("Personal"), [
						"profile",
						"settings",
						"hidden",
						"more/archive",
					])}
					{group(t("Other"), [...available.keys()])}
				</nav>
			</div>
		</div>
	);
}
