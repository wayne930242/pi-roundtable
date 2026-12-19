# RoomDelivery

TLC reached 12 states and 13 steps. The chart draws 10 states and 11 arrows.
The chart does not draw 1 steps that stay in one chart state.

## HostDrained breaks
The shortest path has 5 steps:
0. Both readers subscribed
1. Check only B: Nothing published. A can read but has nothing. B awaits access
2. Publish the card: Card published. A can read but has nothing. B awaits access
3. Render the card for A: Card published. A awaits rendering. B awaits access
4. Publish the next message: Both published. A awaits rendering. B awaits access
5. Card ready for A: Both published. A has the card. B awaits access

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
