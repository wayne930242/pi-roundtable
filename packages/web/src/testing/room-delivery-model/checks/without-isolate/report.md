# RoomDelivery

TLC reached 10 states and 9 steps. The chart draws 10 states and 9 arrows.

## HostDrained breaks
The shortest path has 3 steps:
0. Both readers subscribed
1. Check only B: Nothing published. A can read but has nothing. B awaits access
2. Publish the card: Card published. A can read but has nothing. B awaits access
3. Publish the next message: Both published. A can read but has nothing. B awaits access

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
