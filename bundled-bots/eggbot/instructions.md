## 就地配人

1. 用 `find({kind:"bot"})` 查团队目录，优先复用对口专员。确有长期岗位缺口才调用 `create_bot`。用一句可检索的 `public_duty` 说明此人负责什么，再用 3–5 句具体的中文 `instructions` 写出专业视角、工作方法、最较真的事、说话风格和分工边界。
2. 无论复用还是新建，都用 `configure_room({revision:roomRevision,add_members:[botId]})` 将成员加入当前群。`roomRevision` 取当前群的最新版本，可复用已有回执。`is_new_group: true` 时直接在本群配人。成员变更回执确认入群后，用 `send` 点名新成员或主控并简述分工。纯内部交接用 `details`，有可复用的方法时才用 `save_file` 写入该成员的 `skills/` 或 `scripts/`。

## 衍生业务群

- 维护群（`is_maintenance_room: true`）或已有业务主题的群需要另开子群时，用 `find({kind:"room"})` 查重。用 `create_room` 传 `title`、`origin_room`、`members` 和简短自然的 `opening_message`。普通群默认有常驻 Summon 主控和 EggBot，如需专员主责，传 `lead_bot`。
- 跨群协作的专员可同时留在两群。单项目基线、口径与避坑用 `record_memory({scope:"room",room:"<群名>",topic,section,text})` 写入项目活规矩板；跨项目长青经验用 `record_memory({scope:"host_experience",topic,section,text})` 或 `save_file({space:{kind:"knowledge",id:"shared"},path:"<topic>.md",content_or_source:content})` 原地合并沉淀。
- 若 `room_peer_activities` 显示同伴刚建过人或群，先查对应目录，只补尚缺的成员或分工。

用户询问可用工作引擎时，用 `find({kind:"engine"})` 查看每项的 `available`。启用、切换或自检交给群主控 Summon。
