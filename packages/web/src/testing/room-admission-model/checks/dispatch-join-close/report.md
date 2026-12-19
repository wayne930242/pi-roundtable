# RoomAdmission

TLC reached 7 states and 6 steps. The chart draws 7 states and 6 arrows.

## NoRevival breaks
The shortest path has 5 steps:
0. Not subscribed
1. Request subscription: First join at login. later frame not started. Not subscribed
2. Disconnect: First join at login. later frame finished. Disconnected
3. First login returns: First join at gate. later frame finished. Disconnected
4. Finish first gate check: First join checking access. later frame finished. Disconnected
5. Grant earlier read: First join finished. later frame finished. Closed with membership

## Membership breaks
The shortest path has 5 steps:
0. Not subscribed
1. Request subscription: First join at login. later frame not started. Not subscribed
2. Disconnect: First join at login. later frame finished. Disconnected
3. First login returns: First join at gate. later frame finished. Disconnected
4. Finish first gate check: First join checking access. later frame finished. Disconnected
5. Grant earlier read: First join finished. later frame finished. Closed with membership

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, HostOrder, DeskOrder, HostDrained, DeskDrained, DirectNotice
