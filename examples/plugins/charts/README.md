# 图表代码块（`charts`）

Tano 出厂沙箱模块（`origin: factory`、`domain: sandboxed`，默认不启用，可在市场「内置插件」中按需开启）。

在 Markdown 文档中使用 ` ```chart ` 围栏代码块与简洁的 YAML 语法绘制交互式图表，支持**内联数据**、**文档内 Markdown 表格**、**`.table.json` 工作区数据表**与**工作区对象聚合**四种数据源，同时通过 `charts.render`（内核能力 `tano.service.charts.render`）向其他模块与同页助手提供可复用的 SVG / PNG 图表渲染能力。

---

## 模块定位与能力

| 项目 | 说明 |
| --- | --- |
| 模块 ID | `charts` |
| 来源与执行域 | `origin: factory`，`domain: sandboxed`（Worker + 双层隔离 iframe），默认不启用 |
| 提供能力（`provides`） | `charts.render`（Plugin V2 服务 `render` → 内核能力 `tano.service.charts.render`）：输入与代码块一致的 JSON/YAML spec 与可选数据，输出 SVG 或 PNG（base64） |
| 依赖能力（`requires`） | `tano.objects.read`（`optional: true`）：仅 `source.objects` 需要；`data-tables.query` / `data-tables.list`（`optional: true`，由 `tano.data-tables` 通过能力桥对沙箱开放）：仅 `source.table.dataTable` 需要；提供者缺席或无权限时块内给出明确中文提示，不影响其他数据源 |
| 卸载降级 | `chart` 围栏代码块自动回退为普通 Markdown 代码块，YAML 源码与注释完整保留，工作区文件无任何修改；依赖 `charts.render` 的模块通过 `services.available('charts', 'render')` 检测到 `false` 后优雅隐藏图表入口 |

### 权限清单与理由

| 权限 | 理由 |
| --- | --- |
| `ui` | 注册 `codeBlockRenderers`（接管 `chart` 语言围栏代码块）并在隔离 iframe 中渲染 Chart.js 画布与可视化编辑表单 |
| `documents.read` | 解析 `source.table` 时读取当前文档内容；执行「从光标处表格生成图表」时通过 `editor.active()` 定位光标所在表格 |
| `documents.write` | 执行 `/图表` 斜杠命令、「从光标处表格生成图表」命令及助手工具 `insert_chart` 时写入 ` ```chart ` 代码块（始终校验基线 hash 或走单步可撤销插入） |
| `objects.read` | 解析 `source.objects` 时通过 `objects.query` 分页读取并聚合工作区对象；无权限或对象模块停用时返回明确中文提示 |

> 说明：本模块声明 `onCodeBlock:chart`、`onSlashCommand:insert-chart` 以及命令、视图、助手工具与服务按需激活事件，不使用 `onStartup`。启用后在未打开含 ` ```chart ` 代码块的文档或未触发其他入口前保持待唤醒态（`idle`），零启动开销。

---

## 代码块 YAML 语法

围栏语言为 `chart`，内容为面向中文用户设计的 YAML Schema。配置有语法或字段错误时，块内直接展示**中文错误说明与 1-based 行号**，不会白屏。

### 完整字段说明

```yaml
# 支持以 # 编写注释，可视化编辑回写时自动保留原注释与字段顺序
type: bar            # 必填：bar | line | pie | doughnut | scatter | radar
title: 季度收支概览   # 可选：图表标题（最多 160 字符）

# 方式一：内联数据（未配置 source 时必填）
labels: [一月, 二月, 三月, 四月]
series:
  - name: 收入        # 系列名称
    data: [120, 190, 150, 220] # 数值数组；空值可用 null / -；scatter 支持 [x, y] 或 { x, y }
    color: "#2563eb"  # 可选：#RGB / #RRGGBB 或宿主主题变量名（如 syntax-teal、accent）
  - name: 支出
    data: [80, 110, 95, 130]

# 方式二 / 三 / 四：外部数据源（可选，与 labels/series 二选一；table 与 objects 二选一）
source:
  # 方式二：读取当前文档中的 Markdown 表格
  table: 第一个表格    # 支持：1 / "第一个表格" / "第2个表格" / "最后一个表格" / 表格上方标题文字
  # labelColumn: 0    # 可选：标签列索引（从 0 起）或列名，默认第 0 列
  # valueColumns: [1, 2] # 可选：数值列索引或列名数组，默认自动识别所有数值列

  # 方式三：读取工作区 .table.json 数据表（可选依赖 data-tables.query / data-tables.list）
  # table:
  #   dataTable: 配件选择.table.json  # 数据表相对路径、文件 ID（6 位十六进制）或表名
  #   view: 最终配置                  # 可选：复用指定视图 ID 或视图名称的筛选条件
  #   groupBy: status                 # 必填：分组列 ID 或列名
  #   aggregate: sum                  # 可选：count（默认）| sum | avg | min | max
  #   valueField: cost                # sum / avg / min / max 时必填的数值或公式列 ID / 列名
  #   filters:                        # 可选：附加筛选条件（与视图筛选取交集）
  #     - field: price
  #       operator: gt                # eq | ne | contains | empty | notEmpty | gt | lt
  #       value: 100
  #   sort: desc                      # 可选：desc（默认）| asc | label

  # 方式四：分页聚合工作区对象（需 objects.read 权限）
  # objects:
  #   type: event         # 可选：按对象类型筛选
  #   groupBy: status     # 必填：内置字段（type / name / archived）或对象属性名
  #   aggregate: count    # 可选：count（默认）| sum | avg | min | max
  #   valueField: hours   # sum / avg / min / max 时必填的数值属性名
  #   includeArchived: false # 可选：是否包含归档对象，默认 false
  #   filter:             # 可选：标量属性等值筛选
  #     priority: high
  #   sort: desc          # 可选：desc（默认）| asc | label

# 可选显示选项
options:
  stacked: false      # 堆叠（bar / line）
  legend: bottom      # 图例位置：top | bottom | left | right | none（默认 bottom）
  horizontal: false   # 横向柱状图（bar）
  smooth: false       # 平滑曲线（line）
  fill: false         # 面积填充（line）
  beginAtZero: true   # 数值轴从 0 开始（默认 true）
  xLabel: ""          # X 轴标题
  yLabel: ""          # Y 轴标题
  height: 360         # 建议高度（160–640）
```

### 表格解析规则（`source.table`）

- 自动跳过 YAML frontmatter 与围栏代码块内的伪表格。
- 完整识别 GFM 对齐行（`:---`、`:---:`、`---:`、`---`）与转义管道符 `\|`。
- 自动解析千分位数字（`1,234.56`、`-1,000`）、百分号（`45.2%`，当所有数值列均为百分比时自动附加 `%` 单位）、货币符号前缀（`¥3,400`、`$500`）与行内格式（`**2,345**`）。
- 空单元格与占位符（空字符串、`-`、`—`、`N/A`、`null`、`暂无`）解析为 `null`，避免错误补零。
- 订阅 `documents.changed`、`objects.changed` 与 `workspace.changed` 并做 220 ms 防抖合并，文档表格、`.table.json` 数据表或对象变动（以及 `tano.data-tables` 启停）后自动刷新图表。

---

## 交互入口与 Agent 接入

- **块内工具栏**：
  - **编辑**：打开可视化编辑表单（修改类型、标题、图例、堆叠、标签、系列与颜色），提交 `{ type: 'codeBlock.updateSource', source }` 单步可撤销回写并保留原有注释与字段顺序；文档只读时自动隐藏。
  - **导出 PNG**：以当前主题纸面色为底导出 PNG 图片下载。
  - **刷新**：使用 `source.table` / `source.objects` 时提供手动刷新。
- **斜杠命令 `/图表`**：在光标处插入中文示例 ` ```chart ` 代码块。
- **命令「从光标处表格生成图表」**（命令中心与文档菜单）：读取 `editor.active()` 光标所在表格，经 `ui.pick` 选择图表类型后，携带基线 hash 将关联 `source.table` 的图表代码块插入表格下方（单步可撤销）。
- **跨插件服务 `charts.render`**：
  ```ts
  if (await tano.services.available('charts', 'render')) {
    const image = await tano.services.call('charts', 'render', {
      spec: {
        type: 'bar',
        title: '任务状态分布',
        labels: ['待办', '进行中', '已完成'],
        series: [{ name: '任务数', data: [4, 2, 9] }],
      },
      format: 'svg', // 或 'png'
      theme: 'light',
    });
  }
  ```
- **同页助手工具（`assistantTools`）**：
  - `render_chart`（`read`）：支持内联数据、`source.table`（Markdown 表格与 `.table.json` 数据表）、`source.objects`，直接返回 SVG / PNG（base64 + `dataUrl`）与摘要。
  - `insert_chart`（`write`，经提案确认）：在光标处或指定文档末尾插入校验通过的 ` ```chart ` 代码块。

---

## 已知限制与缺口

1. **AUTP 沙箱 iframe 可见性**：编辑表单内部控件均遵循 AUTP Level 0 语义化 HTML、ARIA 与 `data-autp-id` 标注，且 Worker 注册了 `views.registerUiTreeProvider('chart-block', ...)`。但经浏览器实测，宿主 DOM 编译器无法穿透 `codeBlockRenderer` 的双层 opaque-origin 沙箱 iframe，宿主 `ui.inspect` 仅可见外层 `.tano-plugin-code-block` 容器与「源码」按钮，尚无法直接编入 iframe 内控件；需宿主后续扩展 `codeBlockRenderers` 的 AUTP 桥接。

---

## 本地构建与验证

```sh
# 1. 构建出厂包、生成 THIRD_PARTY_NOTICES.txt 并更新 distro-digests.json
npm run plugin:charts

# 2. 校验包签名与清单
npm run plugin -- verify packages/distro-docs/src/plugins/charts/bundle.tano-plugin.json
npm run distro:digests:check

# 3. 类型检查与单测 / 能力测试 / swap 与回滚验收
npx tsc --project examples/plugins/charts/tsconfig.json
npx vitest run examples/plugins/charts

# 4. 浏览器演示端到端验收
npx playwright test -c tests/e2e/playwright.config.mjs plugins/charts-browser.spec.mjs
```

---

## 开源许可

本模块源码采用 Apache License 2.0（版权所有：九野通衢（深圳）科技有限公司）。随包分发的第三方依赖（`chart.js` MIT、`@kurkle/color` MIT、`yaml` ISC）完整许可文本见 [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt)。
