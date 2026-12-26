import { useEffect, useState } from "react";
import { Icon } from "../components/icons.tsx";
import "../lib/layout-icons.ts";
import { type MenuItem, openMenu } from "../lib/action-menu.ts";
import { translate as t } from "../lib/messages.ts";
import { archive } from "./acts.ts";
import type { SpacesBook } from "./book.ts";
import type { OpenSpace } from "./open-space.ts";
import { RenameSheet } from "./sheets/rename.tsx";
import { ShareSheet } from "./sheets/share.tsx";
import { VersionsSheet } from "./sheets/versions.tsx";
import { useFollow } from "./space-context.ts";

type Open = "share" | "rename" | "versions";

/** In the head of a Space of his own: all that he does with it as a whole. */
export function OwnerMenu({
	book,
	space,
	onLook,
}: {
	book: SpacesBook;
	space: OpenSpace;
	onLook(name: string): void;
}) {
	const { on, versions } = useFollow(book.talks);
	const [open, setOpen] = useState<Open>();
	useEffect(() => {
		if (versions !== space.id) return;
		book.talks.versions = undefined;
		setOpen("versions");
	}, [versions, space.id, book]);
	// A sheet is there from its first opening on, so that it can slide away.
	const [last, setLast] = useState<Open>();
	if (open && open !== last) setLast(open);
	const { view } = space;
	if (!view || view.archivedAt) return null;
	const { id, name } = view;
	const close = () => setOpen(undefined);
	const items: MenuItem[] = [
		{
			id: "share",
			label: t("Who sees it"),
			icon: "people",
			run: () => setOpen("share"),
		},
		{
			id: "rename",
			label: t("Rename"),
			icon: "edit",
			run: () => setOpen("rename"),
		},
		// Without a Builder there is only the one look it has.
		...(on
			? [
					{
						id: "versions",
						label: t("How it looked before"),
						icon: "reset",
						run: () => setOpen("versions"),
					} as const,
				]
			: []),
		{
			id: "archive",
			label: t("Archive"),
			icon: "archive",
			run: () => archive(book, { id, name }),
		},
	];
	return (
		<>
			<button
				type="button"
				className="icon-button"
				aria-label={t("More")}
				aria-haspopup="menu"
				onClick={(event) => {
					const source = event.currentTarget;
					const box = source.getBoundingClientRect();
					openMenu({
						title: name,
						items,
						at: { x: box.right, y: box.bottom },
						ends: true,
						via: "key",
						source,
					});
				}}
			>
				<Icon name="more" />
			</button>
			{last === "share" ? (
				<ShareSheet
					book={book}
					space={space}
					open={open === "share"}
					onClose={close}
					onLook={onLook}
				/>
			) : null}
			{last === "rename" ? (
				<RenameSheet
					book={book}
					space={{ id, name }}
					open={open === "rename"}
					onClose={close}
				/>
			) : null}
			{last === "versions" ? (
				<VersionsSheet
					book={book}
					space={space}
					open={open === "versions"}
					onClose={close}
				/>
			) : null}
		</>
	);
}
