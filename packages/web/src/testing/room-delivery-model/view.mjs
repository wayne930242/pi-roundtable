export const title = "Room delivery order";
const label = { a: "A", b: "B" };
const phase = (r) => {
	if (r.truth === "no") return "lost access";
	if (r.truth === "wait") return "awaits access";
	if (r.h[2])
		return r.h[1] === "card" ? "has both" : "got the message before the card";
	if (r.h[1])
		return r.h[1] === "card" ? "has the card" : "got the message first";
	return r.phase === "paint" ? "awaits rendering" : "can read but has nothing";
};
export function state({ host, desk, reader: { a, b } }) {
	if (a) {
		if (!b.latest) return "Both readers subscribed";
		const posted = host[2]
			? "Both published"
			: host[1]
				? "Card published"
				: "Nothing published";
		return `${posted}. A ${phase(a)}. B ${phase(b)}`;
	}
	if (b.life === 3) return "Disconnected";
	if (b.life === 2)
		return b.h[1] ? "New subscription got the old card" : "Subscribed again";
	if (b.life === 0) return b.truth === "no" ? "Access revoked" : "Unsubscribed";
	if (host[2] === "changed") {
		if (b.hold)
			return b.latest === 2
				? "Waiting for the new check"
				: "Checking access after a room change";
		return b.h[2] ? "Card and change notice received" : "Access restored";
	}
	if (b.hold && desk[2]) return "Prompt and close notice pending";
	if (b.hold && desk[1]) return "Prompt pending";
	if (b.hold)
		return host[2]
			? "Card and message pending"
			: host[1]
				? "Card pending"
				: "Checking access";
	if (host[2] && !b.h[1] && b.phase === "new")
		return "Access restored. Prompt and close notice received";
	if (host[2] && b.h[2]) return "Card and message received in order";
	if (b.h[1]) return "Card received";
	if (b.phase === "paint") return "Rendering the card";
	return host[1] ? "Card published" : "Subscribed";
}
export function step(action, from, to) {
	const who = Object.keys(to.reader).find(
		(id) => JSON.stringify(from.reader[id]) !== JSON.stringify(to.reader[id]),
	);
	const name = to.reader.a ? label[who] : "";
	const r = to.reader[who];
	switch (action) {
		case "Refresh":
			return to.reader.a?.hold
				? "Check both readers separately"
				: to.reader.a
					? "Check only B"
					: "Recheck access";
		case "Changed":
			return "Change the room";
		case "Replace":
			return "Check access again";
		case "Card":
			return "Publish the card";
		case "Post":
			return "Publish the next message";
		case "Begin":
			return r.phase === "paint"
				? name
					? `Render the card for ${name}`
					: "Render the card"
				: "Skip the former subscription";
		case "Finish":
			return name ? `Card ready for ${name}` : "Card ready";
		case "TailFrame":
			return to.host[2] === "changed"
				? "Send the change notice"
				: "Send the next message";
		case "Reply":
			return r.truth === from.reader[who].truth
				? "Earlier check returns"
				: `${name || "Reader"} ${r.truth === "no" ? "loses access" : "can still read"}`;
		case "Prompt":
			return to.desk[2] ? "Close the prompt" : "Open the prompt";
		case "Leave":
			return r.life === 3 ? "Disconnect" : "Unsubscribe";
		case "Rejoin":
			return "Subscribe again on the same socket";
		default:
			throw new Error(`Unlabelled step: ${action}`);
	}
}
