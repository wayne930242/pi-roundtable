import { useEffect, useRef, useState } from "react";
import type { VaultUse, VaultUsesPage } from "../../src/vault/types.ts";
import { useConfig } from "../lib/config.ts";
import { clock, dayLabel } from "../lib/format.ts";
import { frameListeners } from "../lib/frame-taps.ts";
import { translate as t } from "../lib/messages.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import { useKnightName } from "../lib/pocket-knight.ts";
import { reading, resultLabel } from "../lib/vault-results.ts";
import { Icon } from "./icons.tsx";

function Row({ use }: { use: VaultUse }) {
	const name = useKnightName(use.agent);
	const { timeZone } = useConfig();
	const read = reading(use.method);
	return (
		<li>
			<Icon name={read ? "search" : "edit"} size={18} />
			<div>
				{read
					? t("{name} read data", { name })
					: t("{name} changed data", { name })}
				<small>{resultLabel(use.state, use.why)}</small>
			</div>
			<time dateTime={use.createdAt}>
				{dayLabel(use.createdAt, Date.now(), timeZone)}{" "}
				{clock(use.createdAt, timeZone)}
			</time>
		</li>
	);
}
export function VaultHistory({ book, id }: { book: PocketBook; id: string }) {
	const [page, setPage] = useState<VaultUsesPage>();
	const [failed, setFailed] = useState(false);
	const [busy, setBusy] = useState(false);
	const [refresh, setRefresh] = useState(0);
	const generation = useRef(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a socket notification invalidates the first page
	useEffect(() => {
		const changed: Parameters<typeof frameListeners.add>[0] = (frame) => {
			if (frame.type === "pocket" && "uses" in frame && frame.uses)
				setRefresh((n) => n + 1);
		};
		frameListeners.add(changed);
		const current = ++generation.current;
		setBusy(true);
		setFailed(false);
		book.server
			.ask<VaultUsesPage>(`pocket/uses?note=${encodeURIComponent(id)}`)
			.then(
				(answer) => {
					if (generation.current === current) setPage(answer);
				},
				() => {
					if (generation.current === current) setFailed(true);
				},
			)
			.finally(() => {
				if (generation.current === current) setBusy(false);
			});
		return () => {
			generation.current++;
			frameListeners.delete(changed);
		};
	}, [book, id, refresh]);
	const more = async () => {
		if (!page?.next || busy) return;
		const current = generation.current;
		setBusy(true);
		setFailed(false);
		try {
			const next = await book.server.ask<VaultUsesPage>(
				`pocket/uses?${new URLSearchParams({ note: id, cursor: page.next })}`,
			);
			if (current === generation.current)
				setPage({ ...next, uses: [...page.uses, ...next.uses] });
		} catch {
			if (current === generation.current) setFailed(true);
		} finally {
			if (current === generation.current) setBusy(false);
		}
	};
	return (
		<section className="vault-history">
			<h3>{t("Use history")}</h3>
			<ul>
				{page?.uses.map((use) => (
					<Row use={use} key={use.id} />
				))}
			</ul>
			{failed ? (
				<button
					type="button"
					className="secondary"
					onClick={() => setRefresh((n) => n + 1)}
				>
					{t("Try again")}
				</button>
			) : page?.next ? (
				<button
					type="button"
					className="secondary"
					onClick={more}
					disabled={busy}
				>
					{t("Show more")}
				</button>
			) : null}
		</section>
	);
}
