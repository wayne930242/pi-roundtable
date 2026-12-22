import { ArchiveList } from "../components/archive-list.tsx";
import { Icon } from "../components/icons.tsx";
import { useKnights } from "../components/knight-picker.tsx";
import { openAgentSheet } from "../lib/agent-sheet.ts";
import { useSelector } from "../lib/app-store.ts";
import { translate as t } from "../lib/messages.ts";
import { openTeamSheet } from "../lib/team-sheet.ts";

function Groups() {
	const groups = useSelector((state) =>
		state.order.flatMap((key) => {
			const view = state.rooms[key]?.view;
			return view?.kind === "group" ? [view] : [];
		}),
	);
	return (
		<div className="more-rows">
			<button type="button" onClick={() => openTeamSheet({ kind: "group" })}>
				<Icon name="plus" />
				{t("New group")}
			</button>
			{groups.map((group) => (
				<button
					key={group.key}
					type="button"
					onClick={() => openTeamSheet({ kind: "group", name: group.name })}
				>
					<Icon name="table" />
					<span>{group.displayName}</span>
					<small>{t("Edit group")}</small>
				</button>
			))}
		</div>
	);
}

export default function Directory({ section }: { section: string }) {
	const knights = useKnights();
	if (section === "archive")
		return (
			<div className="page">
				<ArchiveList />
			</div>
		);
	return (
		<div className="page">
			{section === "groups" ? (
				<Groups />
			) : (
				<div className="more-rows">
					{knights.map((knight) => (
						<button
							type="button"
							key={knight.name}
							onClick={() => openAgentSheet(knight.name)}
						>
							<Icon name="profile" />
							<span>{knight.displayName}</span>
							{knight.name !== knight.displayName && (
								<small>{knight.name}</small>
							)}
							<Icon name="chevron" />
						</button>
					))}
				</div>
			)}
		</div>
	);
}
