import { useRef } from "react";
import { plural, translate as t } from "../lib/messages.ts";
import { useLeaveQuestion } from "../lib/pocket-leave.ts";
import { Confirm } from "./confirm.tsx";

/** Asks before a logout drops notes that could not be sent. It is loaded with the notebook, for it is needed out of reach. */
export default function PocketLeave() {
	const question = useLeaveQuestion();
	const last = useRef(question);
	if (question) last.current = question;
	if (!last.current) return null;
	return (
		<Confirm
			open={question !== undefined}
			title={t("Some notes are not sent yet")}
			confirmLabel={t("Log out anyway")}
			cancelLabel={t("Stay signed in")}
			tone="danger"
			onConfirm={async () => question?.answer(true)}
			onClose={() => question?.answer(false)}
		>
			<p>
				{plural(
					last.current.count,
					"{count} note has not been sent and will be gone if you log out now.",
					"{count} notes have not been sent and will be gone if you log out now.",
				)}
			</p>
		</Confirm>
	);
}
