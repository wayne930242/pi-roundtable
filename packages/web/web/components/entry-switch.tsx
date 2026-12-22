import { useSelector } from "../lib/app-store.ts";
import { translate as t } from "../lib/messages.ts";
import { conversationEntries } from "../lib/primary-chat.ts";
import { navigate } from "../lib/router.ts";
import { Icon } from "./icons.tsx";
import { WorkEntries } from "./work-entries.tsx";

const stay = (then: () => void) => then();
const home = () => navigate("");

/** The conversation's header: the fixed entries, the open one as its title. */
export function EntrySwitch({
	current,
	muted,
}: {
	current: string;
	muted: boolean;
}) {
	const entries = useSelector(conversationEntries);
	return (
		<>
			<WorkEntries
				heading
				entries={entries}
				current={current}
				leave={stay}
				home={home}
			/>
			{muted ? (
				<Icon
					name="bell-off"
					size={14}
					className="room-muted"
					role="img"
					aria-hidden={false}
					aria-label={t("Notifications are off")}
				/>
			) : null}
		</>
	);
}
