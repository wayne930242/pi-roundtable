import { ArchiveList } from "../components/archive-list.tsx";
import { Icon } from "../components/icons.tsx";
import { useKnights } from "../components/knight-picker.tsx";
import { openAgentSheet } from "../lib/agent-sheet.ts";
import { translate as t } from "../lib/messages.ts";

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
			<div className="more-rows">
				{knights.map((knight) => (
					<button
						type="button"
						key={knight.name}
						onClick={() => openAgentSheet(knight.name)}
					>
						<Icon name="profile" />
						<span>{knight.displayName}</span>
						{knight.name !== knight.displayName && <small>{knight.name}</small>}
						<Icon name="chevron" />
					</button>
				))}
			</div>
		</div>
	);
}
