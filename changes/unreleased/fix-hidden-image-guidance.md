---
type: Fixed
packages: [core]
---
When a tool calls `read_attachment` on an image uploaded with `modelImages: 0`, it now says the image was not shown to the model and points the tool to a document reader.
