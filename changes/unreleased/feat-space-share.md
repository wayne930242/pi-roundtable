---
type: Added
packages: [web]
---
With `spaces` on and `admission: "access"`, an owner can share a Space with people who sign in to the same app.
Each reader sees every page and can use the controls that open content on it or another page.
A form lets the reader add entries of the kinds it offers, up to 200 entries a day in that Space.
The confirmation shows what the reader recorded, even after a retry, using only fields the form still shows.
The owner can try the form in the preview without saving anything.
Only the owner can change entries, ask a knight, start a task, fetch a source, manage schedules, use the helper, see earlier versions or share the Space.
Readers see a schedule’s title, next run and last status, but not the knight’s name or the result.

The server starts with the page’s initial values and adds the values each available control can set, including those of controls that become available in turn.
Answers can change between presses.
All conditions on the same value must hold together, including those of enclosing parts.
The server considers different values independently: it may send a part even if no single order of presses would open it.
The owner’s preview and the helper’s “seen by you alone” notice use the same rule.
A filter only the owner can set gives readers neither the condition nor the field behind it.
The server still applies the query’s standing filters before returning rows.

Stopping a share takes effect on the next request.
If the owner’s account is disabled or the owner loses that role, shares remain on file but give no access until the account is active and the role restored.
Notices name only current readers.
If a reader’s account is disabled or the reader can no longer sign in, the sharing sheet says why the reader cannot see the Space and still lets the owner stop sharing.

A Space can be renamed and archived from its menu. Archiving pauses the schedules that only this Space shows and ends its sharing; the undo beside the notice brings back both, except what was changed since: whoever was stopped meanwhile stays out, and a schedule that somebody paused or resumed by hand stays as it is. The notice after sharing, archiving or undoing either says who sees the Space now, and names the schedules that are paused once it is archived or back. An archive that a failing schedule store left half done is finished by the next press, or by the host within 15 seconds. Put back later from the archived ones, it comes alone: its schedules stay paused and nobody else sees it.
