# CT-J23 服务社周排班与手动考勤

接口以 `openapi/cloud-v1.yaml` 的 Shift 系列定义为准。清单机器编号 CT-23 对应 CT-J23。仅使用 bearer 会话、同校有效绑定及有效 club 群成员，member_id 是群成员本次加入的标识。群主、群管理员负责管理，平台角色不授予群权限。主管理员可在尚未配置时读默认规则或发起配置。普通成员与部长另须处于已登记的任期内，退出后重新入群须重新登记。

## 路径与交互

根路径为 `/api/v1/groups/{groupId}/shifts`。不接收查询参数。日期为北京时间公历日，周键 weekStart 必须是周一，日序为 1 至 7，起止在同一天的整点或半点，区间含起不含止。任期含 valid_from 和 valid_until。管理人与部长任期分别取自现有群身份和服务社任命。

|方法与相对路径|操作与回读|
|---|---|
|GET 根路径|ShiftOrganization。首次管理读取 version 和 rule_version 均为 0。terms 仅管理人可看全量。|
|POST 根路径|ShiftAdminCommand。CONFIGURE 可提交完整 rules 或采用默认值，TERM 设置成员任期和 MEMBER 或 LEADER 角色，END_TERM 结束任期。三者都传组织 expected_version。|
|GET /{weekStart}|ShiftWeek。返回冻结规则、本人冲突和周版本、可见的报名与申请、统计及变更依据。非管理人仅看本人记录和涉及本人的申请。指定部长增看所辖班次的记录和审批，今日名单只列在班 member_id。|
|POST /{weekStart}|ShiftWeekCommand。PUBLISH 传组织 expected_version 和默认 leader_id 或自定义 shifts 二选一。其余有 expected_version 的命令传周版本。发布后返回周版本。|
|GET /{weekStart}/export|仅管理人读已封账的 ShiftExport。只含组、周、版本、成员标识、计数和记录编号，不含姓名、请假原因、课表或云账号。|

所有写请求使用 JSON，必须带 8 至 128 个字母、数字、下划线、点、冒号或连字符组成的 Idempotency-Key。请求体不接受多余字段。理由必填的操作须给出非空理由。写成功为 200，data 为 ShiftReceipt，resource_id 指向操作资源。重复同键同内容返回 REQUEST_DUPLICATE 及原回执，变更路径或请求体返回 409。重放仍校验当前权限。收到 503 保留原键和原请求核实，禁止换键重发。409 版本或业务冲突后先重新读取。接口不返回其他成员的忙闲原文，不调用学校写入，不执行自动考勤。

## 周内规则

- 默认周一、三、四、五 19:00 至 21:00，地点 F01 W111。初始每人每周一次、每班一个名额和一个候补。默认只有正常出勤、迟到、豁免及代班抵扣，缺勤和请假不抵扣。credit_exempt 控制豁免是否抵扣，旧版未填写时按 true 处理。后续修改不重算已发布周。weekly_limit 同时限定每人每周正选加候补数。已发布周保存完整规则及 rule_version。新周独立报名。
- 管理人 ASSIGN 交接当班部长，EDIT 在开班前调整地点与容量，CANCEL_WEEK 在首班前整周停排。部长须为有效 LEADER 并覆盖当班日期。只要人员或任期不符就失去班次权限。无人负责的班次需先交接。
- 本人 JOIN 传 shift_id。按提交顺序分配正选和候补，同一人同班不可重复占位，重叠班次拒绝。本人共享忙闲冲突 BUSY 只作提醒，NOT_SHARED 也能报名。本人 WITHDRAW 传 registration_id，开班前释放名额并依次补位。
- LEAVE 申请请假。SWAP 提供 partner_id 与 target_shift_id，SUBSTITUTE 指定代班人 partner_id。后两者先由对方 RESPOND，再由每个涉及班次的在任部长分别 REVIEW，全部通过才改变名单。不得自审。发起人在批准前可 WITHDRAW_REQUEST，批准后使用新报名编号自行退出，不能回滚对方班次。驳回或失效不占新名额。
- REPORT 仅本人当班开始后申报，ATTENDANCE 仅当班部长为他人手动登记或补录，二者分别保存。VERIFY 核对本人记录，提出异议后计入待核对。CLOSE 由管理人在末班结束后执行，未核实名单不自动判缺勤。封账后仅管理人可 CORRECT 他人考勤，每次更正另记操作人、时刻、理由和前后值并同步重算。history 为按权限裁剪的依据，换班双方不披露请假理由。
- 统计 expected 表示周任务数，present 包含迟到，late 单列，leave、absent、exempt、pending 分别统计，credited 按当周规则抵扣，records 可定位到相应登记。没有确认的任务包含未报名缺口。停排周不计任务。
