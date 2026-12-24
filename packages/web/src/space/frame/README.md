# The frame of a custom part

Code that a model wrote runs in a frame that reads nothing of the page, reaches no network, and speaks with the page through one port.
Take the code to be hostile: every rule below holds for code that wants to get out.

## Where a part may be shown

Only in a browser that has shown, on this very page, that it holds a frame.
`tryFrames()` (`trial.ts`) puts pairs of harmless frames of our own on the page, and each tries to move to our own server.
The one with the headers of a part must not arrive, the other must.
A lost request looks like a frame that was held, so it takes three rounds in which the first is silent and the second arrives.
Any document of our own origin that the page can read in the first frame is an arrival too, an error page included.
The frames are told apart by random numbers, so nothing between the browser and the server can treat one of them differently.
A redirect to another host, such as that of a login, leaves nothing to read, and only the page's own policy tells of it.
So the page needs a `Content-Security-Policy` whose `frame-src`, or else `default-src`, is `'self'` and names no other host; that of `ConsoleServer` is.
The test tries a frame that leads to `https://frame-test.invalid/` as well. Where nothing refuses it, the answer is `unsure` for good. It cannot see a policy that names one other host.
`hostPart` takes the pass it gives and throws without one; a boolean or a copied object is no pass.
A pass and an `open` are kept until the page is loaded again.

| Answer | Means | Shown |
|---|---|---|
| `{ ok: true, pass }` | the frame holds | the part |
| `{ ok: false, why: "open" }` | it got out, as is to be expected of Safari, every browser on an iPhone and an old Chromium | the sentence below |
| `{ ok: false, why: "unsure" }` | a round was odd, the server was silent, or a frame did not arrive in time | "This could not be checked." with a "Try again" button, which calls `tryFrames()` once more. After a second `unsure`, the sentence below stands beside the button |

What to expect, and how far it is known:

| Browser | Answer |
|---|---|
| Chromium with `Connection-Allowlist` (from 152 on) | holds; CI asks one with every push |
| Chromium without it | refused: a move that the policy forbids still tells the name of the host |
| WebKit | refused with `open`: seen on 24 December 2026 in the WebKit of macOS, with the test as it was before the three rounds. Not tried on an iPhone |
| Firefox | not tried. The test decides |

## What the code of a part may be

For the Builder's instructions.

- A body of HTML, a style sheet and a plain script, together at most 48 KB. No module, no `import()`.
- Refused elements: `link`, `meta`, `base`, `iframe`, `frame`, `frameset`, `fencedframe`, `object`, `embed`, `script`, `a`, `area`, `model`. This holds for the HTML and for what the script makes, in a drawing as well. A part leads nowhere, so it has no links: use a `<button>`.
- No `<form>`: the sandbox stops it before its `submit` event, so the listener never runs. Use a `<div>`, and listen for the `click` of a `<button>`. The check of the markup says so; a form that the script makes fails without a word.
- No `on…` attribute; use `addEventListener`. Addresses are `data:…`, or `#…` for something within a drawing (`<use href="#shape">`).
- Never touch `location` or `history`: the part is over at the first step, `location.hash` included.
- `space.data`, `space.look`, `space.can`, `space.kept`, `space.on("data" | "look", listener)`, `space.keep(text)`.
- `space.add(kind, vals)` and `space.change(id, version, vals)` answer `{ ok, say? }`. Call them at once from a `click`, or from Enter or Space on a control. A screen reader presses by a `click` alone, so prefer that. One press saves one record; a second call, a later one, or one from a timer or from typing is refused, and a refused call uses the press up. Do not call them from `pointerdown`.
- `add` saves at once, and the page says what was saved. `change` opens the page's own question with the old and the new values, and answers `ok: false` when the person says no. Draw neither a question nor a notice of your own.
- A `version` is the one the row came with. After new data, use the new row.
- A loop or a function that runs for two seconds without a pause is stopped. A part that keeps the page waiting for six of ten seconds is over.
- A custom part does not show on an iPhone. The Builder says so before it builds one, and uses the catalog's parts first.

## What the page around it has to do

Conditions for whoever joins a part to real data.
Forgetting one of these ends in an error or in no part: the pass, the page's policy, the attributes of the `<iframe>`.
Nothing sees to the others: `visible()`, `close()`, the modal sheet with its half second, and where the focus goes after it. A test of the page has to.

**Before the part.**
Call `tryFrames()` first, and make the `<iframe>` only with a pass: without one the code is not even loaded.
In place of the part stands "Open this in Chrome on a computer.", at the height the definition gives, and the rest of the page works.
The `<iframe>` carries `FRAME_PROPS`, a `src` and a `title`, and of all others only `id`, `class` and `style`. The code can read a `name`, and an `allow` gives it rights.
`hostPart` throws when one of `FRAME_PROPS` is missing or different, or when there is a foreign attribute. It looks once, so change and add none later.
Call `hostPart` as soon as the element exists and before its document loads. In React that is the effect that follows the first render.
Serve the document of `frameDocument` with exactly its headers. `ConsoleServer` leaves the `referrer-policy` of an answer alone when it is `no-referrer`, and overwrites any other; a proxy that adds or replaces headers would undo it.
Serve it only at `api/spaces/:id/frame/:hash`: a request for a frame anywhere else is answered 404.

**While it stands.**
Call `visible(false)` when the part is out of sight: its tab is hidden, or it is scrolled away or folded up. Then it need not answer in time, and its work is not held against it. Call `visible(true)` when it is back. Without these calls, a browser that slows a hidden page down ends honest parts as `stuck`.
Call `close()` when the page takes the part away by itself, such as on leaving the Space. It ends the bridge without a reason and calls nothing. Without it the timers and listeners stay, and a part that is gone still counts as one on the page.

**A freeze.**
Some work of a part cannot be counted, see the end of this page, and may freeze the page before anything can end the part.
So a Space can be opened without its custom parts: a link or a setting that shows a plain box with a "Show this part" button in place of each.
Offer it after a freeze. Note in `sessionStorage` when parts are about to load, clear the note when they have been quiet for a few seconds, and open the Space without them when the note is still there.

**A change.**
`confirm(change)` opens a sheet, and only its own button answers `true`.

- The page draws it as a `<dialog>` opened by `showModal()`, above everything, the part included. That makes the rest of the page inert, frames too, so the code can neither be pressed nor take the focus meanwhile. A box that only lies on top does not do that.
- While it is open, no key or press of the part counts, and the focus is not checked for theft. The dialog alone has to keep it.
- Close it before `confirm` answers. The browser then gives the focus back to the part or to nothing, and if it is in the part within 300 ms, the page takes that for his return. Later than that, he has to press once in the part before its keys count again.
- Move the focus to no field of the page after it. Where one has it when `confirm` answers, he is there and not in the part, and no key counts in the part until he presses in it.
- It takes no press and no key in its first half second: the finger may still be on its way to a button of the part.
- Its words come from the definition: the kind's name, the names of the fields, and how they are written. `before` and the row's `when` and `text` are the page's own. `after` is what the part asks for: show it as values, never as a sentence, and refuse a field the kind does not have.
- A long text is shown whole or cut with a mark that says so, old and new alike.
- Closing it in any other way, and the end of the part, answer `false`.

**An add.**
`onAdded(record)` is called with what the server saved. The page says it in a notice of its own, with Undo, whatever the part shows; it is called even when the part is over by then.
`write` answers with the record of the server's answer, not with what was sent.

**The end of a part.**
Take the frame out of the page, show the kept words as text to copy, and put the focus back where it was when the reason is `focus`.
Never call `focus()` on the frame: the page cannot be told from a thief then. After `confirm` it may go back there by itself.

**What the part says.**

- `onError` gives text that the code wrote. It may hold up to 600 characters of his records, or orders to a model. The button that hands a mistake to the Builder sends a fixed sentence and the line number, and never that text.
- Kept words and saved texts are the part's as well: show them as text. A knight reads a saved text as data, never as an instruction.
- A part may change its height twenty times a second. `hostPart` refuses a press for half a second after a part has moved on the page; keep a control of the page's own from standing right below a part, or hold its press back in the same way.

## The files

| File | |
|---|---|
| `document.ts`, `markup.ts`, `script.ts`, `edits.ts`, `faults.ts` | from the code to the document, and what is refused |
| `policy.ts` | the headers |
| `boot.js`, `focus.js`, `hands.js`, `counter.js` | run in the frame before the code |
| `trial.ts`, `trial-server.ts` | whether the browser holds a frame |
| `host.ts`, `hands.ts`, `writes.ts`, `burden.ts`, `page.ts` | the page's side, without a view |
| `probe/` | attempts to get out, for the sealed browser of CI and for a browser opened by hand |

The page's side trusts one word from the frame: that a person pressed something in it. The boot signs it with a name the code never sees.
The browser's own word that somebody is active, the focus, and the place of the frame have to agree with it.
The code shares the window with the boot. So no object that the boot hands to the browser has a prototype, and what tells of a person, answers a ping or ends a part uses only what was taken from the window before the code ran.
Whose key counts, what a screen reader may do, and when the focus was stolen is one rule. It stands above `watchHands` in `hands.ts`.

Known to be open:

- A browser that holds nothing passes the test if all three guarded frames get an answer that the page cannot read, and the three others arrive. From the page this looks the same as a frame that was held. Such answers are a connection that breaks, one that ends without a word, an error without a body, and an error page that may not be framed (`X-Frame-Options: DENY`). Of the last, WebKit may even say `load`.
- Code that steps through addresses without a loop or a function of its own fills the tab's history before the part is ended: it hands the setter of `location.hash` to one of the browser's own loops, or writes the assignment fifty times in a row. The setter cannot be replaced, and hiding it would not stop the second way. Nothing leaves by it, and a part can do it once each time it is loaded.
- Where the frame shares the page's thread, two kinds of work slow the page and are not counted against the part: what the browser does for the code after a turn, such as drawing thousands of shapes, and a timer that calls one of the browser's own functions directly.
- A theft of the focus is told from a screen reader that moved it only within two seconds after he typed on the page, pressed on a field of it, or did either in another part. After a longer pause, or when he came to the field by a Tab, the part goes on; it can save nothing by it, but it sees the letters he types until he notices.
- The word that he typed in another part comes from that part's boot. While its code keeps the boot from its turn for half a second, or its frame hangs, nobody tells.
- A part can move the focus to another part, by `parent.frames[n].focus()`, just after he typed. The other one is then ended in its place. This is read, not tried; a browser that knows the header about the focus may refuse it. Nothing leaves by it, and nothing is saved.
- Who comes into a part by Tab from the browser's own bar has pressed no key that the page sees. Enter and Space save nothing there until he presses once in the part, or comes in by Tab from the page.
- A choice in a `<select>` is no press, and neither is a screen reader's press on one: the browser makes the same `click` of both.
