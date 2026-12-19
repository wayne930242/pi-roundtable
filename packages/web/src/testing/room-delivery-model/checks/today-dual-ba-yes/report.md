# RoomDelivery

TLC reached 15 states and 15 steps. The chart draws 14 states and 14 arrows.

## HostDrained breaks
The shortest path has 4 steps:
0. 甲乙均已訂閱
1. 兩人分別查核: 尚未發送 甲查核中 乙查核中
2. 發卡片: 已發卡片 甲查核中 乙查核中
3. 接著發訊息: 已發兩則 甲查核中 乙查核中
4. 甲可繼續閱讀: 已發兩則 甲可讀未收 乙查核中

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
