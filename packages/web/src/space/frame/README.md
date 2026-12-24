# The frame of a custom part

Code that a model wrote runs in a frame that reads nothing of the page, reaches no network, and speaks with the page through one port.
Take the code to be hostile: every rule below holds for code that wants to get out.

## Where a part may be shown

Only in a browser that has shown, on this very page, that it holds a frame.
`tryFrames()` (`trial.ts`) puts two harmless frames of our own on the page, and both try to move to our own server.
The one with the headers of a part must not arrive, the other must.
`hostPart` takes the pass it gives and throws without one; a boolean or a copied object is no pass.
The answer is kept until the page is loaded again.

| Answer | Means | Shown |
|---|---|---|
| `{ ok: true, pass }` | the frame holds | the part |
| `{ ok: false, why: "open" }` | it got out, as is to be expected of Safari, every browser on an iPhone and an old Chromium | the sentence below |
| `{ ok: false, why: "unsure" }` | the server was silent, or a frame did not arrive in time | the same sentence; the next call tries again |

What to expect, and how far it is known:

| Browser | Answer |
|---|---|
| Chromium with `Connection-Allowlist` (from 152 on) | holds; CI asks one with every push |
| Chromium without it | refused: a move that the policy forbids still tells the name of the host |
| WebKit | must be refused: in a probe its frames moved to our server, header or not. The test of frames itself has not been run in it |
| Firefox | not tried. The test decides |

## What the code of a part may be

For the Builder's instructions.

- A body of HTML, a style sheet and a plain script, together at most 48 KB. No module, no `import()`.
- Refused elements: `link`, `meta`, `base`, `iframe`, `frame`, `frameset`, `fencedframe`, `object`, `embed`, `script`, `a`, `area`, `model`. This holds for the HTML and for what the script makes, in a drawing as well. A part leads nowhere, so it has no links: use a `<button>`.
- No `on…` attribute; use `addEventListener`. Addresses are `data:…`, or `#…` for something within a drawing (`<use href="#shape">`).
- Never touch `location` or `history`: the part is over at the first step, `location.hash` included.
- `space.data`, `space.look`, `space.can`, `space.kept`, `space.on("data" | "look", listener)`, `space.keep(text)`.
- `space.add(kind, vals)` and `space.change(id, version, vals)` answer `{ ok, say? }`. Call them at once from a `click`, or from Enter or Space on a control. One press saves one record; a second call, a later one, or one from a timer or from typing is refused, and a refused call uses the press up. Do not call them from `pointerdown`.
- `add` saves at once, and the page says what was saved. `change` opens the page's own question with the old and the new values, and answers `ok: false` when the person says no. Draw neither a question nor a notice of your own.
- A `version` is the one the row came with. After new data, use the new row.
- A loop or a function that runs for two seconds without a pause is stopped. A part that keeps the page waiting for six of ten seconds is over.
- A custom part does not show on an iPhone. The Builder says so before it builds one, and uses the catalog's parts first.

## What the page around it has to do

Conditions for whoever joins a part to real data. `hostPart` cannot see to these.

**Before the part.**
Call `tryFrames()` first, and make the `<iframe>` only with a pass: without one the code is not even loaded.
In place of the part stands "Open this in Chrome on a computer.", at the height the definition gives, and the rest of the page works.
Serve the document of `frameDocument` with its headers unchanged. The page's server sets a `referrer-policy` of its own on every answer; this one must keep `no-referrer`.
Serve it only at `api/spaces/:id/frame/:hash`: a request for a frame anywhere else is answered 404.

**A change.**
`confirm(change)` opens a sheet, and only its own button answers `true`.

- The page draws it as a modal dialog above everything, the part included.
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

Known to be open:

- Code that hands the setter of `location.hash` to one of the browser's own loops fills the tab's history before the part is ended. Nothing leaves by it, and it can be done once.
- Where the frame shares the page's thread, work that the browser does for the code after a turn, such as drawing thousands of shapes, slows the page and is not counted against the part.
