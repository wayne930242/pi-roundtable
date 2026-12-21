import { useEffect, useRef, useState } from "react";
import type { ConnectorRequestCardView as Card } from "../../src/api-types.ts";
import { taskRequest } from "../lib/api.ts";
import { store, useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { useLive } from "../lib/live.ts";
import { translate as t } from "../lib/messages.ts";
import { hrefFor } from "../lib/router.ts";
import { Icon } from "./icons.tsx";

interface Snapshot {
	owner: string;
	connects: number;
	sources: number;
	cards: Card[];
}

/** Within one grant, accept the newest answer that has arrived, even if another read has begun. */
export function useConnectorCards(primary: boolean): Card[] {
	const { connectorParts, panes } = useConfig();
	const enabled =
		primary && connectorParts?.manage && panes.includes("connectors");
	const { version } = useLive();
	const { owner, connects, sources, revision } = useSelector((state) => ({
		owner:
			state.connection === "open" && !state.forbidden && !state.gate?.length
				? state.principal?.id
				: undefined,
		connects: state.connects,
		sources: state.connectorSources,
		revision: state.revision,
	}));
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const reads = useRef<{
		asked: number;
		taken: number;
		signal: AbortSignal;
	}>(undefined);
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a grant boundary cancels the whole generation
	useEffect(() => {
		const controller = new AbortController();
		reads.current = { asked: 0, taken: 0, signal: controller.signal };
		setSnapshot(undefined);
		return () => controller.abort();
	}, [enabled, owner, connects, sources]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: revision and version signal a new snapshot
	useEffect(() => {
		const generation = reads.current;
		if (!enabled || !owner || !generation) return;
		const sequence = ++generation.asked;
		const { signal } = generation;
		const accept = (cards?: Card[]) => {
			const state = store.getState();
			if (
				signal.aborted ||
				sequence < generation.taken ||
				state.connects !== connects ||
				state.connectorSources !== sources
			)
				return;
			generation.taken = sequence;
			setSnapshot(cards && { owner, connects, sources, cards });
		};
		taskRequest<{ cards: Card[] }>(owner, "rooms/connector-requests", {
			signal,
		}).then(
			({ cards }) => accept(cards),
			() => accept(),
		);
	}, [enabled, owner, connects, sources, revision, version]);

	useEffect(() => {
		if (!snapshot?.cards.length) return;
		const expiry = Math.min(
			...snapshot.cards.map((card) => Date.parse(card.expiresAt)),
		);
		const timer = setTimeout(
			() => {
				setSnapshot((held) =>
					held === snapshot
						? { ...held, cards: held.cards.filter(live) }
						: held,
				);
			},
			Math.max(0, expiry - Date.now()),
		);
		return () => clearTimeout(timer);
	}, [snapshot]);
	return enabled &&
		snapshot &&
		snapshot.owner === owner &&
		snapshot.connects === connects &&
		snapshot.sources === sources
		? snapshot.cards.filter(live)
		: [];
}

const live = (card: Card) => Date.parse(card.expiresAt) > Date.now();

/** The link opens the same form as the agent's original URL. There is no card answer or chat send. */
export function ConnectorCard({ card }: { card: Card }) {
	const { timeZone } = useConfig();
	const origin = card.thread
		? card.source
			? t("From a thread in {name}", { name: card.source })
			: t("From a thread")
		: card.source && t("Source: {name}", { name: card.source });
	const title = `${t("Connector")}${card.name ? ` · ${card.name}` : ""}`;
	const expiry = t("Expires {at} ({zone})", {
		at: when(card.expiresAt, timeZone),
		zone: timeZone,
	});
	return (
		<article data-connector-request={card.id} data-status="waiting">
			<div className="request-heading">
				<Icon name="chain" size={18} />
				<strong>{title}</strong>
				<span>{t("Single-use link")}</span>
			</div>
			<div className="request-context">
				{origin && <span>{origin}</span>}
				<span>{t("Opens the form only.")}</span>
			</div>
			<div className="request-footer">
				<time dateTime={card.expiresAt}>
					<Icon name="schedules" size={18} />
					{expiry}
				</time>
				<a href={`${hrefFor("connectors")}?add=${encodeURIComponent(card.id)}`}>
					{t("Open form")}
					<Icon name="openForm" size={18} />
					<span className="visually-hidden">
						{` — ${[title, origin, expiry].filter(Boolean).join(" · ")}`}
					</span>
				</a>
			</div>
		</article>
	);
}
