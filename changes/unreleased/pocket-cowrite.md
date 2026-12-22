---
type: Added
packages: [core, web]
---
An owner can invite one knight to a note in the private notebook (`appearance.pocket`). While the note is open, its title and text go to that knight's model, which proposes changes to single paragraphs. Nothing changes in the note until the owner takes a suggestion, and sending the knight away stops a reading in progress.

`COMPLETIONS` (`Completions`) asks one of the host's models a single question outside every conversation. The model reads only the system prompt and the text of the request; the call has no tools, history or memory and is stored nowhere.
