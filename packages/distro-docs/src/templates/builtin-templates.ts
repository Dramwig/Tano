import type { DataField, DataOptionColor, DataTable, DataValue, DataView } from '@tano.page/protocol';
import type { DocumentTemplate, TemplateFile } from './workspace-templates';

/*
 * Built-in templates showcase what a Tano page can be: a cover and icon, dashboards built from
 * columns, live data table views and charts embedded in the page, buttons that add prefilled
 * records, callouts, tabs and toggles, and folder home pages with nested sub-pages.
 *
 * Markdown bodies stay in Chinese like the rest of the bundled sample content; names and
 * descriptions are translated through the UI catalog. Containers are written the way the editor
 * serializes them (outer fences one colon longer than inner ones) so saving keeps them stable.
 */

/* ------------------------------------------------------------ helpers */

const view = (id: string, name: string, extra: Partial<DataView> = {}): DataView => ({
  id, name, type: 'table', filters: [], sorts: [], groupBy: '', hiddenFields: [], widths: {}, aggregates: {}, wrap: false, freeze: true, ...extra,
});
const chart = (id: string, name: string, kind: 'donut' | 'bar' | 'number', value: string, extra: Partial<DataView> = {}) =>
  view(id, name, { type: 'chart', chart: { kind, value, aggregate: value ? 'sum' : 'count' }, ...extra });
const eq = (field: string, value: string) => ({ id: `f-${field}`, field, operator: 'eq' as const, value });
const select = (id: string, name: string, colors: Record<string, DataOptionColor>, multi = false): DataField =>
  ({ id, name, type: multi ? 'multiselect' : 'select', options: Object.keys(colors), optionColors: colors });
/** The table identity and name are assigned from the created file. */
function table(fields: DataField[], rows: Record<string, DataValue>[], views: DataView[], icon?: string) {
  const value: DataTable = {
    version: 1, id: '000000', name: '数据表', archived: false, ...(icon ? { icon } : {}), fields,
    rows: rows.map((values, index) => ({ id: `r${index + 1}`, values })), views,
  };
  return JSON.stringify(value, null, 2) + '\n';
}
const embed = (title: string, url: string) => `:::embed\n\n[${title}](${url})\n\n:::`;
const button = (title: string, url: string) => `:::button\n\n[${title}](${url})\n\n:::`;
/** Panels take headings or blocks; panel titles are kept for other Markdown readers. */
const columns = (widths: string, ...panels: [string, string][]) =>
  `:::::columns${widths ? ` widths=${widths}` : ''}\n\n${panels
    .map(([title, body]) => `::::panel ${JSON.stringify(title)}\n\n${body.trim()}\n\n::::`)
    .join('\n\n')}\n\n:::::`;
const tabs = (...panels: [string, string][]) =>
  `::::tabs\n\n${panels.map(([title, body]) => `:::panel ${JSON.stringify(title)}\n\n${body.trim()}\n\n:::`).join('\n\n')}\n\n::::`;
const header = (lines: Record<string, string>) =>
  `---\n${Object.entries(lines).map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n`;
const files = (list: TemplateFile[], entry = list[0]!.path) =>
  ({ files: list, entry, content: list.find(file => file.path === entry)!.content });

/* ================================================================ 生活 · 理财助手 */

const accounts = ['工资卡', '零钱', '指数基金', '信用卡'];
const financeFiles: TemplateFile[] = [
  { path: 'README.md', content: `${header({ title: '"{{title}}"', width: 'full', icon: '💰', cover: 'tano:cma-173658', type: '理财', updated: '"{{date}}"' })}

${columns('24,42,34',
  ['快捷操作', `### 快捷操作

${button('新增支出', '收支记录.table.json?类型=支出')}

${button('新增收入', '收支记录.table.json?类型=收入')}

${button('新增转账', '收支记录.table.json?类型=转账')}

### 快速导航

- [如何开始](如何开始.md)
- [我的钱包](我的钱包.table.json)
- [收支记录](收支记录.table.json)
- [每月预算](每月预算.table.json)`],
  ['我的钱包', embed('资产分布', '我的钱包.table.json#资产分布')],
  ['我的净资产', `${embed('总资产', '我的钱包.table.json#总资产')}

> [!TIP]
> 余额为负的信用卡不计入左侧分布图，但会从总资产中扣除。`],
)}

## 本月收支

${columns('50,50',
  ['支出构成', embed('支出构成', '收支记录.table.json#支出构成')],
  ['收支对比', embed('收支对比', '收支记录.table.json#收支对比')],
)}

${embed('最近记录', '收支记录.table.json#全部记录')}

## 预算

${embed('每月预算', '每月预算.table.json#预算进度')}
` },
  { path: '如何开始.md', content: `${header({ title: '"如何开始"', icon: '🧭' })}

← 返回 [{{title}}](README.md)

> [!NOTE]
> 三分钟上手：先改钱包，再记一笔，最后看看首页的图表如何变化。

1. 打开 [我的钱包](我的钱包.table.json)，把示例账户改成你自己的，填上当前余额。
2. 在首页点「新增支出」，日期会自动填今天，选好分类和金额即可。
3. 在 [每月预算](每月预算.table.json) 里给每个分类定一个上限。

<details>
<summary>为什么首页的图表会自动更新？</summary>

首页里的图表和表格都是数据表的「视图」，不是截图。改动任何一条记录，所有引用它的页面都会同步。

</details>

<details>
<summary>可以加自己的分类吗？</summary>

可以。在收支记录里点「分类」列标题，编辑选项即可，图表会自动出现新的分类。

</details>
` },
  { path: '我的钱包.table.json', content: table([
    { id: 'name', name: '账户', type: 'text' },
    select('kind', '类型', { 储蓄: 'blue', 现金: 'green', 投资: 'purple', 信用: 'red' }),
    { id: 'balance', name: '当前余额', type: 'number' },
    { id: 'counted', name: '计入总资产', type: 'checkbox' },
    { id: 'note', name: '备注', type: 'text' },
  ], [
    { name: accounts[0]!, kind: '储蓄', balance: 22585, counted: true },
    { name: accounts[1]!, kind: '现金', balance: 1000, counted: true },
    { name: accounts[2]!, kind: '投资', balance: 10112.5, counted: true, note: '每月定投' },
    { name: accounts[3]!, kind: '信用', balance: -520, counted: true, note: '每月 5 日还款' },
  ], [
    view('wallet', '我的钱包', { widths: { name: 160, note: 200 }, aggregates: { balance: 'sum' } }),
    chart('distribution', '资产分布', 'donut', 'balance', { groupBy: 'name', filters: [eq('counted', 'true')] }),
    chart('total', '总资产', 'number', 'balance', { filters: [eq('counted', 'true')] }),
  ], '👛') },
  { path: '收支记录.table.json', content: table([
    { id: 'name', name: '摘要', type: 'text' },
    { id: 'date', name: '日期', type: 'date' },
    select('type', '类型', { 支出: 'red', 收入: 'green', 转账: 'gray' }),
    select('category', '分类', { 餐饮: 'orange', 交通: 'blue', 购物: 'pink', 居住: 'brown', 娱乐: 'purple', 工资: 'green', 理财: 'yellow', 其他: 'gray' }),
    { id: 'amount', name: '金额', type: 'number' },
    select('account', '账户', Object.fromEntries(accounts.map((name, index) => [name, (['blue', 'green', 'purple', 'red'] as const)[index]!]))),
    { id: 'note', name: '备注', type: 'text' },
  ], [
    { name: '午餐', date: '{{date}}', type: '支出', category: '餐饮', amount: 32, account: '零钱' },
    { name: '地铁通勤', date: '{{date}}', type: '支出', category: '交通', amount: 6, account: '零钱' },
    { name: '本月工资', date: '{{date}}', type: '收入', category: '工资', amount: 12000, account: '工资卡' },
    { name: '房租', date: '{{date}}', type: '支出', category: '居住', amount: 3200, account: '工资卡' },
    { name: '电影', date: '{{date}}', type: '支出', category: '娱乐', amount: 78, account: '信用卡' },
    { name: '日用品', date: '{{date}}', type: '支出', category: '购物', amount: 156, account: '信用卡' },
    { name: '基金定投', date: '{{date}}', type: '转账', category: '理财', amount: 1000, account: '指数基金' },
  ], [
    view('all', '全部记录', { sorts: [{ field: 'date', direction: 'desc' }], widths: { name: 160, note: 180 }, aggregates: { amount: 'sum' } }),
    chart('spending', '支出构成', 'donut', 'amount', { groupBy: 'category', filters: [eq('type', '支出')] }),
    chart('balance', '收支对比', 'bar', 'amount', { groupBy: 'type' }),
    view('board', '按分类', { type: 'board', groupBy: 'category' }),
  ], '🧾') },
  { path: '每月预算.table.json', content: table([
    { id: 'name', name: '分类', type: 'text' },
    { id: 'budget', name: '预算', type: 'number' },
    { id: 'spent', name: '已用', type: 'number' },
    { id: 'left', name: '剩余', type: 'formula', formula: '[budget] - [spent]' },
    { id: 'ratio', name: '使用率 %', type: 'formula', formula: 'IF([budget] > 0, ROUND([spent] / [budget] * 100, 0), 0)' },
  ], [
    { name: '餐饮', budget: 1500, spent: 820 },
    { name: '交通', budget: 300, spent: 126 },
    { name: '购物', budget: 800, spent: 456 },
    { name: '娱乐', budget: 400, spent: 78 },
  ], [
    view('progress', '预算进度', { widths: { name: 140 }, aggregates: { budget: 'sum', spent: 'sum', left: 'sum' } }),
    chart('used', '已用分布', 'bar', 'spent', { groupBy: 'name' }),
  ], '🎯') },
];

/* ================================================================ 工作 */

const meeting = `${header({ title: '"{{title}}"', icon: '🗓️', cover: 'tano:cma-128363', type: '会议纪要', date: '"{{date}}"', attendees: '"{{owner}}"', tags: '[会议]' })}

> [!CUSTOM:🎯]
> **这次会议要回答的问题：** 用一句话写下会议目标，散会前回头检查是否达成。

${columns('60,40',
  ['议程', `### 议程

1. 回顾上次的行动项
2. 本次的核心议题
3. 风险与需要的支持`],
  ['信息', `### 信息

- **日期** {{date}}
- **参与人** {{owner}}
- **记录人** 待补充`],
)}

## 讨论要点

- 每个议题记录关键事实与不同意见，而不是逐字记录。

## 决定

> [!IMPORTANT]
> 记录已经达成共识的结论，以及做出决定的理由。

## 行动项

- [ ] 下一步要做的事 · 负责人 · 截止日期
- [ ] 需要同步给谁

<details>
<summary>原始记录</summary>

会议中的速记、截图和链接放在这里，正文保持简洁。

</details>
`;

const weekly = `${header({ title: '"{{title}}"', icon: '🌤️', cover: 'tano:cma-125234', type: '周报', period: '"{{date}}"', project: '"{{project}}"', tags: '[周报]' })}

> [!CUSTOM:✨]
> **本周一句话：** 用一句话概括这一周最重要的进展。

${columns('50,50',
  ['本周完成', `### ✅ 本周完成

- 完成的工作与可见的成果
- 附上文档或数据链接`],
  ['下周计划', `### 🎯 下周计划

- [ ] 最重要的一件事
- [ ] 第二优先级的事`],
)}

## 关键数据

| 指标 | 本周 | 上周 | 变化 |
| --- | ---: | ---: | ---: |
| 指标名称 | 0 | 0 | — |

## 风险与阻塞

> [!WARNING]
> 哪些事情可能延期？需要谁提供什么支持？

## 学到的东西

记录这周值得留下来的经验，下一次可以做得更好的地方。
`;

const prd = `${header({ title: '"{{title}}"', icon: '📐', cover: 'tano:commons-60895828', type: '需求文档', status: '草稿', owner: '"{{owner}}"', updated: '"{{date}}"', tags: '[产品, 需求]' })}

> [!NOTE]
> **一句话说明：** 我们要为 **谁** 解决 **什么问题**，做到之后会发生 **什么变化**。

## 背景与目标

${tabs(
  ['为什么做', '描述用户现在遇到的问题、出现的频率和影响范围。附上反馈原文或数据。'],
  ['成功标准', '| 指标 | 现状 | 目标 |\n| --- | ---: | ---: |\n| 核心指标 | — | — |\n| 体验指标 | — | — |'],
  ['不做什么', '- 明确本期不包含的范围，避免需求蔓延。'],
)}

## 用户流程

\`\`\`mermaid
flowchart LR
  A[发现入口] --> B[完成关键操作]
  B --> C{是否成功}
  C -- 是 --> D[获得结果]
  C -- 否 --> E[清晰的提示与恢复]
\`\`\`

## 需求清单

| 优先级 | 需求 | 说明 |
| --- | --- | --- |
| P0 | 必须有的能力 | 没有它就不能发布 |
| P1 | 应该有的能力 | 显著提升体验 |
| P2 | 可以有的能力 | 有余力再做 |

## 待决问题

- [ ] 需要和设计确认的问题
- [ ] 需要和研发确认的问题

> [!CAUTION]
> 涉及数据迁移、权限或计费的变更，发布前需要额外评审。
`;

const projectFiles: TemplateFile[] = [
  { path: 'README.md', content: `${header({ title: '"{{title}}"', width: 'full', icon: '🧭', cover: 'tano:met-45434', type: '项目', status: '进行中', owner: '"{{owner}}"', start: '"{{date}}"', tags: '[项目]' })}

> [!CUSTOM:🎯]
> **项目目标：** 我们希望在什么时间之前，达成什么可以衡量的结果？

${columns('26,38,36',
  ['快捷操作', `### 快捷操作

${button('新建任务', '任务看板.table.json?状态=待开始')}

${button('记录风险', '任务看板.table.json?状态=待开始&优先级=P0')}

### 项目页面

- [需求与范围](需求与范围.md)
- [会议记录](会议记录/README.md)
- [复盘](复盘.md)`],
  ['任务进度', embed('任务进度', '任务看板.table.json#任务进度')],
  ['关键信息', `### 关键信息

- **负责人** {{owner}}
- **开始日期** {{date}}
- **相关团队** 待补充

${embed('剩余工作量', '任务看板.table.json#剩余工作量')}`],
)}

## 任务看板

${embed('任务看板', '任务看板.table.json#看板')}

## 里程碑

- [ ] 明确需求与范围
- [ ] 完成第一版方案
- [ ] 内部试用
- [ ] 正式发布与复盘
` },
  { path: '需求与范围.md', content: `${header({ title: '"需求与范围"', icon: '📋' })}

← 返回 [{{title}}](README.md)

## 要解决的问题

用两三句话描述用户的问题，以及为什么现在要解决。

${columns('50,50',
  ['本期包含', '### ✅ 本期包含\n\n- 核心能力'],
  ['本期不做', '### 🚫 本期不做\n\n- 留到以后的事'],
)}

## 验收标准

- [ ] 可以被验证的完成条件
` },
  { path: '任务看板.table.json', content: table([
    { id: 'name', name: '任务', type: 'text' },
    select('status', '状态', { 待开始: 'gray', 进行中: 'blue', 待验收: 'orange', 已完成: 'green' }),
    select('priority', '优先级', { P0: 'red', P1: 'orange', P2: 'gray' }),
    { id: 'owner', name: '负责人', type: 'text' },
    { id: 'due', name: '截止日期', type: 'date' },
    { id: 'estimate', name: '工作量', type: 'number' },
    { id: 'left', name: '剩余', type: 'formula', formula: 'IF([status] = "已完成", 0, [estimate])' },
  ], [
    { name: '确认需求范围', status: '已完成', priority: 'P0', estimate: 2, due: '{{date}}' },
    { name: '完成方案设计', status: '进行中', priority: 'P0', estimate: 3, due: '{{date}}' },
    { name: '搭建原型', status: '进行中', priority: 'P1', estimate: 5 },
    { name: '内部试用', status: '待开始', priority: 'P1', estimate: 3 },
    { name: '整理发布说明', status: '待开始', priority: 'P2', estimate: 1 },
  ], [
    view('board', '看板', { type: 'board', groupBy: 'status' }),
    view('all', '全部任务', { widths: { name: 220 }, aggregates: { estimate: 'sum', left: 'sum' } }),
    chart('progress', '任务进度', 'donut', '', { groupBy: 'status' }),
    chart('remaining', '剩余工作量', 'number', 'left'),
  ], '✅') },
  { path: '会议记录/README.md', content: `${header({ title: '"会议记录"', icon: '🗓️' })}

← 返回 [{{title}}](../README.md)

项目相关的会议都放在这个文件夹里，在文件树中右键这一页选择「新建子文档」即可添加。

- [启动会](启动会.md)
` },
  { path: '会议记录/启动会.md', content: `${header({ title: '"启动会"', type: '会议纪要', date: '"{{date}}"', tags: '[会议]' })}

> [!CUSTOM:🎯]
> 对齐目标、范围与分工，让每个人知道接下来两周要做什么。

## 决定

## 行动项

- [ ] 确认分工
- [ ] 约定下一次同步时间
` },
  { path: '复盘.md', content: `${header({ title: '"复盘"', icon: '🔁' })}

← 返回 [{{title}}](README.md)

${columns('',
  ['做得好', '### 👍 做得好\n\n哪些做法值得保留？'],
  ['可以更好', '### 🤔 可以更好\n\n哪里卡住了，为什么？'],
  ['下次尝试', '### 💡 下次尝试\n\n下一次具体要改变什么？'],
)}

## 关键数据

${embed('全部任务', '任务看板.table.json#全部任务')}

## 经验沉淀

> [!TIP]
> 把值得复用的做法写成一句话，下一个项目开工前读一遍。
` },
];

/* ================================================================ 学习 */

const courseFiles: TemplateFile[] = [
  { path: 'README.md', content: `${header({ title: '"{{title}}"', width: 'full', icon: '📚', cover: 'tano:commons-15376991-2', type: '课程', start: '"{{date}}"', tags: '[学习, 课程]' })}

> [!CUSTOM:🎓]
> **学完以后，我希望能：** 写下一个具体的目标，比如独立完成某个项目。

${columns('62,38',
  ['课程进度', embed('课程进度', '课程表.table.json#课程表')],
  ['学习统计', `${embed('掌握程度', '课程表.table.json#掌握程度')}

${button('新增一讲', '课程表.table.json?状态=未开始')}`],
)}

## 作业与考试

${columns('70,30',
  ['作业', embed('作业看板', '作业与考试.table.json#看板')],
  ['操作', `### 快捷操作

${button('新增作业', '作业与考试.table.json?类型=作业&状态=待完成')}

${button('新增考试', '作业与考试.table.json?类型=考试&状态=待完成')}

### 复习

- [问题集](问题集.md)
- [第1讲 · 导论](第1讲.md)`],
)}
` },
  { path: '第1讲.md', content: `${header({ title: '"第1讲 · 导论"', icon: '📝', type: '课堂笔记', date: '"{{date}}"' })}

← 返回 [{{title}}](README.md)

> [!NOTE]
> **本讲要点：** 学完这一讲，用三句话说清楚它讲了什么。

${columns('50,50',
  ['概念', '### 概念\n\n用自己的话写下定义。'],
  ['例子', '### 例子\n\n一个能帮你记住它的例子。'],
)}

## 公式与推导

$$
f(x) = \\sum_{i=1}^{n} w_i x_i + b
$$

## 我的疑问

- [ ] 课后要弄清楚的问题（整理到 [问题集](问题集.md)）
` },
  { path: '问题集.md', content: `${header({ title: '"问题集"', icon: '❓' })}

← 返回 [{{title}}](README.md)

点开问题前先自己回答一遍，再展开对照。

<details>
<summary>问题一：这门课最核心的概念是什么？</summary>

在这里写下答案，以及它和其他概念的联系。

</details>

<details>
<summary>问题二：一个容易混淆的地方</summary>

写下正确理解和常见误区。

</details>
` },
  { path: '课程表.table.json', content: table([
    { id: 'name', name: '章节', type: 'text' },
    select('status', '状态', { 未开始: 'gray', 学习中: 'blue', 已复习: 'green' }),
    { id: 'date', name: '日期', type: 'date' },
    select('mastery', '掌握', { 熟练: 'green', 一般: 'yellow', 薄弱: 'red' }),
    { id: 'summary', name: '一句话总结', type: 'text' },
  ], [
    { name: '第1讲 · 导论', status: '学习中', date: '{{date}}', mastery: '一般' },
    { name: '第2讲', status: '未开始' },
    { name: '第3讲', status: '未开始' },
  ], [
    view('list', '课程表', { widths: { name: 180, summary: 220 } }),
    chart('mastery', '掌握程度', 'donut', '', { groupBy: 'status' }),
  ], '🗂️') },
  { path: '作业与考试.table.json', content: table([
    { id: 'name', name: '名称', type: 'text' },
    select('type', '类型', { 作业: 'blue', 考试: 'purple', 项目: 'orange' }),
    select('status', '状态', { 待完成: 'gray', 进行中: 'blue', 已提交: 'green' }),
    { id: 'due', name: '截止日期', type: 'date' },
    { id: 'score', name: '得分', type: 'number' },
  ], [
    { name: '第一次作业', type: '作业', status: '进行中', due: '{{date}}' },
    { name: '期中考试', type: '考试', status: '待完成' },
  ], [
    view('board', '看板', { type: 'board', groupBy: 'status' }),
    view('all', '全部', { sorts: [{ field: 'due', direction: 'asc' }], aggregates: { score: 'average' } }),
  ], '📅') },
];

const paper = `${header({ title: '"{{title}}"', icon: '📄', cover: 'tano:commons-15830038-2', type: '论文笔记', authors: '待补充', year: '2026', venue: '待补充', link: '""', read: '"{{date}}"', tags: '[论文]' })}

> [!CUSTOM:💡]
> **一句话总结：** 这篇论文用 **什么方法** 解决了 **什么问题**，效果如何。

## 精读

${tabs(
  ['问题', '作者想解决什么问题？为什么之前的方法不够好？'],
  ['方法', '核心思路是什么？关键的假设和公式：\n\n$$\n\\mathcal{L} = \\mathcal{L}_{task} + \\lambda \\mathcal{L}_{reg}\n$$'],
  ['实验', '| 数据集 | 基线 | 本文 |\n| --- | ---: | ---: |\n| — | — | — |'],
  ['局限', '作者承认的局限，以及我认为存在的问题。'],
)}

## 我的想法

${columns('50,50',
  ['值得借鉴', '### 👍 值得借鉴\n\n可以用在自己研究里的想法。'],
  ['存疑', '### ❓ 存疑\n\n不认同或需要验证的地方。'],
)}

<details>
<summary>摘录与引用</summary>

> 原文中值得引用的句子，注明页码。

</details>
`;

const researchFiles: TemplateFile[] = [
  { path: '课题总览.md', content: `${header({ title: '"{{title}}"', width: 'full', icon: '🔬', cover: 'tano:nasa-pia01322', type: '研究课题', status: '探索中', start: '"{{date}}"', tags: '[研究]' })}

> [!CUSTOM:🧪]
> **研究问题：** 用一个可以回答的问题描述这个课题。

${columns('28,36,36',
  ['快捷操作', `### 快捷操作

${button('新增文献', '文献/文献清单.table.json?阅读状态=待读')}

${button('新增实验', '实验/实验台账.table.json?状态=计划中')}

### 文件夹

- [阅读笔记](文献/阅读笔记.md)
- [实验记录](实验/实验记录.md)
- [论文大纲](写作/论文大纲.md)`],
  ['阅读进度', embed('阅读进度', '文献/文献清单.table.json#阅读进度图')],
  ['实验状态', embed('实验状态', '实验/实验台账.table.json#实验状态')],
)}

## 文献

${embed('文献清单', '文献/文献清单.table.json#阅读看板')}

## 假设

1. 第一个假设
2. 第二个假设
` },
  { path: '文献/文献清单.table.json', content: table([
    { id: 'name', name: '标题', type: 'text' },
    { id: 'authors', name: '作者', type: 'text' },
    { id: 'year', name: '年份', type: 'number' },
    select('status', '阅读状态', { 待读: 'gray', 略读: 'yellow', 精读: 'blue', 已整理: 'green' }),
    select('topic', '主题', { 方法: 'purple', 数据: 'orange', 综述: 'brown', 应用: 'pink' }, true),
    { id: 'link', name: '链接', type: 'url' },
    { id: 'note', name: '一句话', type: 'text' },
  ], [
    { name: '示例：领域综述', status: '已整理', topic: ['综述'], year: 2024 },
    { name: '示例：代表性方法', status: '精读', topic: ['方法'], year: 2025 },
    { name: '示例：公开数据集', status: '略读', topic: ['数据'], year: 2023 },
    { name: '示例：最新进展', status: '待读', topic: ['方法', '应用'], year: 2026 },
  ], [
    view('board', '阅读看板', { type: 'board', groupBy: 'status' }),
    view('all', '全部文献', { widths: { name: 260, note: 240 } }),
    chart('progress', '阅读进度图', 'donut', '', { groupBy: 'status' }),
  ], '📚') },
  { path: '文献/阅读笔记.md', content: `${header({ title: '"阅读笔记"', icon: '🖊️' })}

每读完一篇，在这里留下三行：它做了什么、对我有什么用、还有什么疑问。需要精读的论文，可以用「论文精读」模板单独建一页。

## 示例：领域综述

- **做了什么：**
- **对我有用：**
- **疑问：**
` },
  { path: '实验/实验台账.table.json', content: table([
    { id: 'name', name: '实验', type: 'text' },
    { id: 'date', name: '日期', type: 'date' },
    select('status', '状态', { 计划中: 'gray', 运行中: 'blue', 成功: 'green', 失败: 'red' }),
    { id: 'variable', name: '变量', type: 'text' },
    { id: 'result', name: '结果', type: 'number' },
    { id: 'conclusion', name: '结论', type: 'text' },
  ], [
    { name: '基线复现', status: '成功', date: '{{date}}', result: 0.82 },
    { name: '消融：去掉模块 A', status: '运行中' },
    { name: '更大数据集', status: '计划中' },
  ], [
    view('all', '全部实验', { widths: { name: 220, conclusion: 280 }, aggregates: { result: 'max' } }),
    chart('status', '实验状态', 'bar', '', { groupBy: 'status' }),
  ], '🧪') },
  { path: '实验/实验记录.md', content: `${header({ title: '"实验记录"', icon: '🧫', type: '实验记录', date: '"{{date}}"' })}

> [!NOTE]
> 一次实验一个小节：先写预期，再写结果，最后对照。

## 基线复现

${columns('50,50',
  ['预期', '### 预期\n\n实验前写下预期结果。'],
  ['实际', '### 实际\n\n实验后记录真实结果。'],
)}

**设置：**

\`\`\`text
参数、环境与随机种子
\`\`\`
` },
  { path: '写作/论文大纲.md', content: `${header({ title: '"论文大纲"', icon: '✍️' })}

1. 引言：问题、动机、贡献
2. 相关工作
3. 方法
4. 实验
5. 讨论与局限
6. 结论

> [!TIP]
> 先写每一节的第一句话，整篇论文的逻辑就清楚了。
` },
];

const knowledgeFiles: TemplateFile[] = [
  { path: '从这里开始.md', content: `${header({ title: '"{{title}}"', width: 'full', icon: '🗂️', cover: 'tano:commons-60887653' })}

> [!CUSTOM:🧠]
> 这个知识库按「行动性」分成四个文件夹：越靠前，越需要你现在关注。

${columns('',
  ['项目', '### 🚀 项目\n\n有截止日期的目标。\n\n[示例项目](项目/示例项目.md)'],
  ['领域', '### 🌱 领域\n\n需要长期维护的责任。\n\n[健康](领域/健康.md)'],
  ['资源', '### 📦 资源\n\n以后可能用到的资料。\n\n[收藏清单](资源/收藏清单.table.json)'],
  ['归档', '### 🗄️ 归档\n\n已完成或不再活跃。\n\n[关于归档](归档/关于归档.md)'],
)}

## 最近收藏

${embed('收藏清单', '资源/收藏清单.table.json#卡片')}

${button('收藏一篇', '资源/收藏清单.table.json?类型=文章')}

## 收件箱

新的想法先写进 [收件箱](收件箱.md)，每周花十分钟把它们整理到上面四个文件夹。
` },
  { path: '收件箱.md', content: `${header({ title: '"收件箱"', icon: '📥' })}

- [ ] 随手记下的想法，不用分类
- [ ] 每周整理一次
` },
  { path: '项目/示例项目.md', content: `${header({ title: '"示例项目"', icon: '🚀', status: '进行中', deadline: '""' })}

> [!NOTE]
> 项目要有明确的完成标准。完成后把整页拖进「归档」。

## 完成标准

## 下一步

- [ ] 第一件可以马上开始的事
` },
  { path: '领域/健康.md', content: `${header({ title: '"健康"', icon: '🌱' })}

需要长期保持的标准，例如每周运动三次。

## 标准

## 习惯记录
` },
  { path: '资源/收藏清单.table.json', content: table([
    { id: 'name', name: '名称', type: 'text' },
    select('kind', '类型', { 文章: 'blue', 书: 'brown', 视频: 'red', 工具: 'purple' }),
    { id: 'link', name: '链接', type: 'url' },
    { id: 'read', name: '已读', type: 'checkbox' },
    { id: 'note', name: '为什么收藏', type: 'text' },
  ], [
    { name: '示例：一篇好文章', kind: '文章', read: false, note: '讲清楚了一个难懂的概念' },
    { name: '示例：一本书', kind: '书', read: true },
    { name: '示例：一个工具', kind: '工具', read: false },
  ], [
    view('cards', '卡片', { type: 'cards' }),
    view('all', '全部', { widths: { name: 240, note: 280 } }),
    chart('kinds', '按类型', 'donut', '', { groupBy: 'kind' }),
  ], '📦') },
  { path: '归档/关于归档.md', content: `${header({ title: '"关于归档"', icon: '🗄️' })}

完成的项目、不再关注的资料，都可以移到这里。归档不是删除——搜索和链接仍然有效。
` },
];

/* ================================================================ 生活 */

const journal = `${header({ title: '"{{title}}"', icon: '☀️', cover: 'tano:commons-33991904', type: '手记', date: '"{{date}}"', mood: '🙂', tags: '[日记]' })}

> [!CUSTOM:🌱]
> **今天最想完成的一件事：**

${columns('50,50',
  ['感谢', '### 🙏 感谢\n\n1. 一个让我感激的人\n2. 一件顺利的小事\n3. 一个美好的瞬间'],
  ['收获', '### ✨ 今天的收获\n\n- 学到的一点新东西'],
)}

## 今天

- [ ] 最重要的一件事
- [ ] 照顾好自己的一件小事

## 晚间回顾

<details>
<summary>睡前花两分钟写一写</summary>

**今天最好的时刻：**

**明天想做得不一样的：**

</details>
`;

const travelFiles: TemplateFile[] = [
  { path: 'README.md', content: `${header({ title: '"{{title}}"', width: 'full', icon: '✈️', cover: 'tano:wikiart-sorolla-white-boat-1905', type: '旅行', depart: '"{{date}}"', tags: '[旅行]' })}

> [!CUSTOM:🧳]
> **这趟旅行想要的感觉：** 放松、探索，还是和谁好好待在一起？

${columns('28,38,34',
  ['旅行手册', `### 快捷操作

${button('记一笔花费', '旅行预算.table.json?已支付=是')}

### 旅行手册

- [每日行程](每日行程.md)
- [行李清单](行李清单.md)
- [旅行预算](旅行预算.table.json)`],
  ['预算分布', embed('预算分布', '旅行预算.table.json#预算分布')],
  ['关键信息', `### 📍 关键信息

- **出发** {{date}}
- **目的地** 待补充
- **住宿** 待补充

${embed('已花费', '旅行预算.table.json#已花费')}`],
)}

## 出发前

- [ ] 证件与签证
- [ ] 交通与住宿预订
- [ ] 下载离线地图

> [!IMPORTANT]
> 把证件和订单截图也放一份在这里，没有网络时也能打开。

## 花费明细

${embed('花费明细', '旅行预算.table.json#全部')}
` },
  { path: '每日行程.md', content: `${header({ title: '"每日行程"', icon: '🗺️' })}

← 返回 [{{title}}](README.md)

${tabs(
  ['第一天', '| 时间 | 安排 | 备注 |\n| --- | --- | --- |\n| 上午 | 出发 | — |\n| 下午 | 入住、附近散步 | — |\n| 晚上 | 当地晚餐 | — |'],
  ['第二天', '| 时间 | 安排 | 备注 |\n| --- | --- | --- |\n| 上午 | — | — |\n| 下午 | — | — |'],
  ['备选', '下雨或太累时可以去的地方。'],
)}
` },
  { path: '行李清单.md', content: `${header({ title: '"行李清单"', icon: '🎒' })}

← 返回 [{{title}}](README.md)

${columns('50,50',
  ['证件与电子', '### 证件与电子\n\n- [ ] 身份证 / 护照\n- [ ] 手机与充电器\n- [ ] 充电宝'],
  ['衣物与日用', '### 衣物与日用\n\n- [ ] 换洗衣物\n- [ ] 洗漱用品\n- [ ] 常用药品'],
)}
` },
  { path: '旅行预算.table.json', content: table([
    { id: 'name', name: '项目', type: 'text' },
    { id: 'date', name: '日期', type: 'date' },
    select('category', '类别', { 交通: 'blue', 住宿: 'purple', 餐饮: 'orange', 门票: 'green', 购物: 'pink', 其他: 'gray' }),
    { id: 'planned', name: '预算', type: 'number' },
    { id: 'actual', name: '实际', type: 'number' },
    { id: 'diff', name: '差额', type: 'formula', formula: '[planned] - [actual]' },
    { id: 'paid', name: '已支付', type: 'checkbox' },
  ], [
    { name: '往返交通', category: '交通', planned: 1200, actual: 1080, paid: true },
    { name: '住宿', category: '住宿', planned: 1500, paid: false },
    { name: '餐饮', category: '餐饮', planned: 800, paid: false },
    { name: '门票', category: '门票', planned: 300, paid: false },
  ], [
    view('all', '全部', { widths: { name: 180 }, aggregates: { planned: 'sum', actual: 'sum', diff: 'sum' } }),
    chart('plan', '预算分布', 'donut', 'planned', { groupBy: 'category' }),
    chart('spent', '已花费', 'number', 'actual'),
  ], '💳') },
];

const readingFiles: TemplateFile[] = [
  { path: 'README.md', content: `${header({ title: '"{{title}}"', width: 'full', icon: '📖', cover: 'tano:commons-80548151', type: '阅读' })}

> [!CUSTOM:🌿]
> 读过的书会变成你的一部分。每读完一本，留下一句话。

${columns('26,74',
  ['操作', `### 快捷操作

${button('想读一本', '书架.table.json?状态=想读')}

${button('开始在读', '书架.table.json?状态=在读')}

${embed('今年读完', '书架.table.json#今年读完')}`],
  ['书架', embed('书架', '书架.table.json#书架')],
)}

## 阅读统计

${columns('50,50',
  ['状态', embed('阅读状态', '书架.table.json#阅读状态')],
  ['评分', embed('类别', '书架.table.json#按类别')],
)}

## 读书笔记

- [示例：一本好书](读书笔记/示例.md)
` },
  { path: '书架.table.json', content: table([
    { id: 'name', name: '书名', type: 'text' },
    { id: 'author', name: '作者', type: 'text' },
    select('status', '状态', { 想读: 'gray', 在读: 'blue', 读完: 'green', 搁置: 'brown' }),
    select('genre', '类别', { 小说: 'pink', 历史: 'brown', 科普: 'blue', 商业: 'orange', 哲学: 'purple' }),
    select('rating', '评分', { '★★★★★': 'yellow', '★★★★': 'yellow', '★★★': 'gray' }),
    { id: 'finished', name: '读完日期', type: 'date' },
    { id: 'quote', name: '一句话', type: 'text' },
  ], [
    { name: '示例：一本小说', author: '待补充', status: '读完', genre: '小说', rating: '★★★★★', finished: '{{date}}', quote: '让人一口气读完' },
    { name: '示例：一本历史', author: '待补充', status: '在读', genre: '历史' },
    { name: '示例：一本科普', author: '待补充', status: '想读', genre: '科普' },
    { name: '示例：一本商业书', author: '待补充', status: '想读', genre: '商业' },
  ], [
    view('shelf', '书架', { type: 'board', groupBy: 'status' }),
    view('all', '全部', { widths: { name: 200, quote: 240 } }),
    chart('status', '阅读状态', 'donut', '', { groupBy: 'status' }),
    chart('genre', '按类别', 'bar', '', { groupBy: 'genre' }),
    chart('done', '今年读完', 'number', '', { filters: [eq('status', '读完')] }),
  ], '📚') },
  { path: '读书笔记/示例.md', content: `${header({ title: '"示例：一本好书"', icon: '🔖' })}

← 返回 [{{title}}](../README.md)

> [!NOTE]
> **一句话：** 这本书最打动我的地方。

## 摘录

> 值得反复读的句子。

## 我的想法
` },
];

export const builtinTemplates: DocumentTemplate[] = [
  { id: 'finance', name: '理财助手', shape: 'pages', ...files(financeFiles) },
  { id: 'project', name: '项目空间', shape: 'pages', ...files(projectFiles) },
  { id: 'meeting', name: '会议纪要', content: meeting },
  { id: 'weekly', name: '周报', content: weekly },
  { id: 'prd', name: '产品需求文档', content: prd },
  { id: 'course', name: '课程笔记本', shape: 'pages', ...files(courseFiles) },
  { id: 'paper', name: '论文精读', content: paper },
  { id: 'research', name: '研究课题', shape: 'folder', ...files(researchFiles) },
  { id: 'knowledge', name: '个人知识库', shape: 'folder', ...files(knowledgeFiles) },
  { id: 'reading', name: '阅读书架', shape: 'pages', ...files(readingFiles) },
  { id: 'travel', name: '旅行手册', shape: 'pages', ...files(travelFiles) },
  { id: 'journal', name: '每日手记', content: journal },
];
