import { useEffect, useState } from "react";
import type { ConfigView } from "../src/api-types.ts";
import { ConnectionGate } from "./components/connection-gate.tsx";
import { Failure, Loading } from "./components/states.tsx";
import { Console, loadShell } from "./console.tsx";
import { api, messageOf, setPushSubscribe } from "./lib/api.ts";
import { ConfigContext } from "./lib/config.ts";
import { setHomeMode } from "./lib/home-mode.ts";
import { initLook } from "./lib/look.ts";
import { loadBuiltInMessages, setPresentation } from "./lib/messages.ts";
import { coordinatorHome, steadyWorkspace } from "./lib/primary-chat.ts";
import { setRouting } from "./lib/router.ts";
import { sharedHome } from "./lib/shared-spaces.ts";
import { initSkins } from "./lib/skins.ts";

export function App() {
	const [config, setConfig] = useState<ConfigView>();
	const [error, setError] = useState<string>();
	useEffect(() => {
		api
			.config()
			.then(async (loaded) => {
				// The locale the bootstrap named is usually the same; a host with none in the page names it here, and wording that fails to load leaves the page in English rather than unusable.
				await loadBuiltInMessages(loaded.locale).catch((failure) =>
					console.warn("the built-in wording failed to load", failure),
				);
				setPresentation(loaded);
				initLook(loaded.look);
				initSkins(loaded.characterSkins);
				// With a primary chat the list has its own URL, including when it is the first pane.
				setRouting(
					loaded.mountPath,
					coordinatorHome(loaded)
						? ""
						: sharedHome(loaded)
							? "space"
							: loaded.panes[0],
					steadyWorkspace(loaded) || sharedHome(loaded),
				);
				setHomeMode(loaded.app?.home === "chats" ? "chats" : "rooms");
				setPushSubscribe(loaded.push?.subscribe);
				document.documentElement.lang = loaded.locale ?? "en";
				await loadShell(loaded);
				setConfig(loaded);
				document.title = loaded.title;
			})
			.catch((failure) => setError(messageOf(failure)));
	}, []);
	if (!config)
		return (
			<div className="page">
				{error ? <Failure message={error} /> : <Loading />}
			</div>
		);
	const shell = <Console config={config} />;
	return (
		<ConfigContext.Provider value={config}>
			{/* The connection opens before the first render under it, which a room reloaded in place asks for. A person with no rooms still has it: their notices and the gate arrive on it. */}
			{config.app ? (
				<ConnectionGate protocol={config.app.protocol}>{shell}</ConnectionGate>
			) : (
				shell
			)}
		</ConfigContext.Provider>
	);
}
