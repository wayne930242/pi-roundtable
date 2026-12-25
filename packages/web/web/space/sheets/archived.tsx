import type { SpacesView } from "../../../src/api-types.ts";
import { Icon } from "../../components/icons.tsx";
import { Sheet } from "../../components/sheet.tsx";
import { translate as t } from "../../lib/messages.ts";
import { hrefFor } from "../../lib/router.ts";
import { bringBack } from "../acts.ts";
import type { SpacesBook } from "../book.ts";
import { useRead } from "./read.ts";
import { Unread } from "./unread.tsx";

/** The Spaces put away. Each still opens, to be read. */
export function ArchivedSheet({
	book,
	open,
	onClose,
}: {
	book: SpacesBook;
	open: boolean;
	onClose(): void;
}) {
	const { answer, failed, again } = useRead<SpacesView>(
		book,
		"spaces?archived=1",
		open,
		`${book.archived}`,
	);
	return (
		<Sheet open={open} title={t("Archived Spaces")} onClose={onClose}>
			<p className="space-small">
				{t(
					"All that is in them is kept. Their schedules are paused, and nobody else sees them.",
				)}
			</p>
			{answer ? (
				<ul className="space-put-away">
					{answer.spaces.map(({ id, name }) => (
						<li key={id}>
							<a href={hrefFor("space", id)} onClick={onClose}>
								<span>{name}</span>
								<Icon name="chevron" size={18} />
							</a>
							<button
								type="button"
								className="secondary"
								aria-label={t("Put “{name}” back", { name })}
								onClick={() => {
									onClose();
									void bringBack(book, { id, name });
								}}
							>
								{t("Put it back")}
							</button>
						</li>
					))}
				</ul>
			) : (
				<Unread failed={failed} again={again} />
			)}
		</Sheet>
	);
}
