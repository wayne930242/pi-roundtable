import { Confirm } from "../components/confirm.tsx";
import { translate as t } from "../lib/messages.ts";
import { useLeaveQuestion } from "./leave.ts";

/** Asks before a logout drops words he typed into a Space and did not save. */
export function SpaceLeave() {
	const answer = useLeaveQuestion();
	return (
		<Confirm
			open={answer !== undefined}
			title={t("Something you typed in a Space is not saved yet")}
			confirmLabel={t("Log out anyway")}
			cancelLabel={t("Stay signed in")}
			tone="danger"
			onConfirm={async () => answer?.(true)}
			onClose={() => answer?.(false)}
		>
			<p>{t("It will be gone if you log out now.")}</p>
		</Confirm>
	);
}
