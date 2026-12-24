---
type: Added
packages: [web]
---
The buttons and schedules of a Space work. A button starts a task with a knight and then follows it in place: at work, its last report, done or stopped, with the way to the task. Another one says its words to the coordinator as the person's own message. A schedule of the person's own can be paused, resumed and run once now. A press whose answer is lost is asked again and never done twice, and a task whose knight never came can be started again after two minutes. All of it is the owner's alone.

`spaces.sources[].read` is called for the owner alone, with days and series ids only: when they open a Space whose copy of the numbers is over an hour old, or press for new ones. The copy is kept by day; a day without a number is asked for again a day later. A source that fails or takes over 20 seconds leaves the last good one, and the page says since when, also where it offers no way to ask again. A day or a series that is left out has no number, so throw when a series cannot be read. A last number that is not of today shows its day. It must heed its `signal`: until a call settles the source is not asked again, for two minutes at most. Numbers that cannot be right are not kept.

Knights have three more tools where Spaces are on: `space_list`, `space_read` and `space_add`. In a turn for an owner, every knight reads all of that owner's Spaces and can add entries under its own name, at most 20 in a turn; none changes or removes an entry. What the tools answer is hidden from other people's turns. A host with a tool of one of these names has to rename it, for it does not start with two.
