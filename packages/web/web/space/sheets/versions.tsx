import type { VersionsView } from "../../../src/api-types.ts";
import { Sheet } from "../../components/sheet.tsx";
import { translate as t } from "../../lib/messages.ts";
import type { SpacesBook } from "../book.ts";
import { wentBack } from "../builder/wording.ts";
import type { OpenSpace } from "../open-space.ts";
import { useRead } from "./read.ts";
import { Unread } from "./unread.tsx";

/** Every look a Space has had, and the way back to each. */
export function VersionsSheet({
	book,
	space,
	open,
	onClose,
}: {
	book: SpacesBook;
	space: OpenSpace;
	open: boolean;
	onClose(): void;
}) {
	const { answer, failed, again } = useRead<VersionsView>(
		book,
		`spaces/${space.id}/versions`,
		open,
		JSON.stringify([
			space.view?.version,
			space.view?.people,
			book.talks.stamps.get(space.id),
		]),
	);
	return (
		<Sheet open={open} title={t("How it looked before")} onClose={onClose}>
			<p className="space-small">
				{t("Going back changes the pages alone. Nothing you recorded is lost.")}
			</p>
			{answer ? (
				<ol className="space-versions">
					{answer.versions.map((one) => {
						const { n, say, when, shut } = one;
						const now = n === answer.version;
						return (
							<li key={n} aria-current={now || undefined}>
								<span>
									{say}
									<small>{when}</small>
									{one.from ? (
										<small>
											{t("{knight} asked the Helper to make this", {
												knight: one.from.name,
											})}
										</small>
									) : null}
									{one.disclosure?.map((text) => (
										<small key={text}>{text}</small>
									))}
								</span>
								{now ? (
									<b>{t("Now")}</b>
								) : shut ? (
									<small>{t("Does not open any more")}</small>
								) : (
									<button
										type="button"
										className="secondary"
										aria-label={t("Back to this one: {say}, {when}", {
											say,
											when,
										})}
										onClick={() => {
											onClose();
											void book.talks.back(
												space.id,
												n,
												answer.version,
												wentBack(one),
												one.mark,
											);
										}}
									>
										{t("Back to this one")}
									</button>
								)}
							</li>
						);
					})}
				</ol>
			) : (
				<Unread failed={failed} again={again} />
			)}
		</Sheet>
	);
}
