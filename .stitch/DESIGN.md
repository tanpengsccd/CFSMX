---
name: 'CFSM Emerald Light Gen-2'
description: 'CFSMX 多服务器监控与 Cloudflare All-in-One 管理控制台共享设计系统，覆盖浅色与深色模式，并与 Google Stitch 全局设计系统 Verdant Core 对齐。'
title: 'CFSM Emerald Light Gen-2 v1.3.0 · Aligned with Google Stitch Global Design System: Verdant Core (assets/4131425679880826882)'
version: 1.3.0
globalDesignSystem:
  name: 'Verdant Core'
  assetId: 'assets/4131425679880826882'
colors:
  primary: '#047857'
  on-primary: '#ffffff'
  primary-hover: '#065f46'
  primary-dark: '#10b981'
  on-primary-dark: '#04241a'
  secondary: '#526071'
  accent: '#eef7f3'
  on-accent: '#065f46'
  accent-dark: '#0f2922'
  on-accent-dark: '#6ee7b7'
  neutral: '#fbfcfd'
  surface: '#ffffff'
  on-surface: '#0b0e14'
  on-surface-variant: '#526071'
  surface-dim: '#eef0f4'
  surface-container: '#eef0f4'
  background: '#fbfcfd'
  background-dark: '#090c12'
  surface-dark: '#121720'
  popover-dark: '#161c27'
  text-primary: '#0b0e14'
  text-primary-dark: '#f4f6f9'
  text-secondary: '#526071'
  text-secondary-dark: '#94a3b8'
  text-muted: '#526071'
  border: '#e2e5eb'
  border-dark: '#222936'
  border-control: '#828fa1'
  border-control-dark: '#5c6c84'
  outline: '#e2e5eb'
  border-subtle: '#eef0f4'
  border-subtle-dark: '#1c2330'
  error: '#cd1526'
  error-hover: '#b00007'
  error-dark: '#ff6362'
  error-hover-dark: '#ff7c77'
  warning: '#92400e'
  warning-soft: '#fef3c7'
  warning-dark: '#fbbf24'
  warning-soft-dark: '#2d210a'
  success: '#047857'
  success-soft: '#ecfdf5'
  success-dark: '#10b981'
  success-soft-dark: '#0e2c23'
  info: '#0369a1'
  info-soft: '#eff6ff'
  info-dark: '#38bdf8'
  info-soft-dark: '#0f2233'
typography:
  display-lg:
    fontFamily: 'Geist'
    fontSize: 48px
    fontWeight: 700
    lineHeight: 1.2
  display-lg-mobile:
    fontFamily: 'Geist'
    fontSize: 36px
    fontWeight: 700
    lineHeight: 1.25
  headline-lg:
    fontFamily: 'Geist'
    fontSize: 32px
    fontWeight: 700
    lineHeight: 1.25
  headline-md:
    fontFamily: 'Geist'
    fontSize: 28px
    fontWeight: 600
    lineHeight: 1.25
  headline-sm:
    fontFamily: 'Geist'
    fontSize: 24px
    fontWeight: 600
    lineHeight: 1.3
  title-lg:
    fontFamily: 'Geist'
    fontSize: 20px
    fontWeight: 600
    lineHeight: 1.3
  body-md:
    fontFamily: 'Geist'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: 'Geist'
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
  label-sm:
    fontFamily: 'Geist'
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.5
  mono-sm:
    fontFamily: 'JetBrains Mono'
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.5
rounded:
  sm: 6px
  DEFAULT: 8px
  md: 8px
  lg: 12px
  xl: 16px
  full: 9999px
spacing:
  unit: 8px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
motion:
  fast:
    duration: 150ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
  standard:
    duration: 240ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
---

# CFSM Emerald Light Gen-2 v1.3.0 · Aligned with Google Stitch Global Design System: Verdant Core (`assets/4131425679880826882`)

唯一设计源为 [Google Stitch 项目](https://stitch.google.com/projects/12759568053391743449) 与全局设计系统 `Verdant Core`（`assets/4131425679880826882`）。本文件（`.stitch/DESIGN.md`）为 CFSMX 仓内唯一设计真源，管理端与监控看板通过 [主题样式](../src/frontend/styles/main.css) 消费单源语义变量，禁止组件自行决定页面底色或偏离色阶。

## Verdant Core Token Mapping (Light & Dark)

| 语义角色 | Stitch `Verdant Core` 角色 | 浅色 Token（Light） | 深色 Token（Dark） | 对比度与约束 |
| :--- | :--- | :--- | :--- | :--- |
| 画布背景 | `background` / `background-dark` | `--background: #fbfcfd` | `--background: #090c12` | 冷白/曜石蓝灰，禁用纯黑 `#000000` |
| 主卡片表面 | `surface` / `surface-dark` | `--card: #ffffff` | `--card: #121720` | 与画布保持明确阶梯与 `1px` 边框 |
| 浮层/弹出面 | `surface-container-lowest` / `popover-dark` | `--popover: #ffffff` | `--popover: #161c27` | 浅色配双层柔和投影，深色逐级提亮 |
| 主强调与主按钮 | `primary-container` / `primary-dark` | `--primary: #047857` / `--primary-foreground: #ffffff` | `--primary: #10b981` / `--primary-foreground: #04241a` | 浅色 `5.48:1`、深色 `6.51:1`，全屏至多 1 个实心 Primary |
| 轻翡翠选中面 | `accent` / `on-accent` | `--accent: #eef7f3` / `--accent-foreground: #065f46` | `--accent: #0f2922` / `--accent-foreground: #6ee7b7` | 用于激活导航、分段选中与温和高亮 |
| 正文与次要文字 | `text-primary` / `text-secondary` | `--foreground: #0b0e14` / `--muted-foreground: #526071` | `--foreground: #f4f6f9` / `--muted-foreground: #94a3b8` | 全部正文与辅字 ≥ `4.5:1`，业务辅字最小 `12px` |
| 分隔与控件边框 | `border` / `border-control` | `--border: #e2e5eb` / `--border-control: #828fa1` | `--border: #222936` / `--border-control: #5c6c84` | 控件边框四面 ≥ `3.2:1` 非文本对比度 |
| 状态四态色 | `success` / `warning` / `error` / `info` | `#047857` / `#92400e` / `#cd1526` / `#0369a1` | `#10b981` / `#fbbf24` / `#ff6362` / `#38bdf8` | 成对声明浅/深软底，状态辅以文字与图标 |

## 五大核心组件原语与管理端规范

沿 8px 网格排布，控件间距 8px，区块内边距 16–24px。Geist 正文 14–16px，全部业务说明、角标与辅助标签字号严格 `>= 12px`（仅 SVG 拓扑图内部坐标系文字除外）。反馈使用 `150ms cubic-bezier(0.23, 1, 0.32, 1)`，布局过渡约 `240ms`，全量尊重 `prefers-reduced-motion`。

- **单屏单 Primary**：单屏最多一个实心主按钮，使用 `bg-emerald-700 text-white hover:bg-emerald-800 dark:bg-emerald-500 dark:text-slate-950`（对齐 `--primary: #047857`）。次按钮用 `.action`（桌面统一 `36px` 基线高）。输入用 `.setting-input`，保留键盘焦点环。
- **1. 大容器折叠（`CollapsibleSection`）**：采用 CSS Grid `0fr ↔ 1fr` 平滑过渡 + 收起态 `inert` + 展开态 `overflow: visible`（防内部菜单/浮层被裁）+ 可选 `storageKey` 持久化 + `reveal-setting` 冒泡自动展开；大容器外框采用 `overflow-clip bg-clip-padding` 防止四角漏色。
- **2. 分段单选（`SegmentedControl`）**：严禁硬编码 `self-start` 破坏父级对齐；统一 `36px`（紧凑 `32px`）外框基线高度，文字 `>= 12px`，`role="radiogroup"` / `role="radio"` 与方向键循环，移动端热区 `>= 44px`。
- **3. 下拉选择器（`SelectMenu`）**：全仓零原生 `<select>`；采用视口确定长度 `min(Npx, calc(100vw - 32px))` 破除 `w-fit` 祖先锁宽掉行；超过 `6` 项自动启用带中文 IME 保护的防抖模糊搜索；面板经 `Teleport to="body"` 逃逸裁剪容器。
- **4. 统一浮层栈（`useStackedModalLayer` + `ModalDialog`）**：模块级唯一 LIFO 浮层栈，捕获阶段 `Escape` 仅关栈顶一层，引用计数滚动锁防泄漏；**跨路由跳转与浏览器后退（`popstate`）自动关闭全部残留浮层/抽屉并释放滚动锁与 `inert`**。
- **5. 底部提示栈（`BottomStack`）**：统一协调 Toast 与底部安全区 `env(safe-area-inset-bottom)`；弹窗开启时底部/右下角避让弹窗右上角 `×` 关闭键，`sameModal` 走紧凑自动消退模式。
- **其余共享原语**：`Switch`（翡翠胶囊开关）、`StitchCheckbox`（确认与多选）、`LockedControlGuard`（真实 `disabled`/`inert` 阻断键盘穿透）、`DependencyChips`、`SecretField`（首尾掩码、write-only）、`DdnsDomainTagInput`、`StorageMeter`、`DangerConfirmModal`（非破坏性增量开通确认必须显式传 `undoable: false`，严禁误入延迟撤回队列；严禁原生 `window.confirm`）。

## Scoped CSS 与静态 QA 机器门禁

- **Scoped CSS 安全红线**：Vue `<style scoped>` 块内严禁编写 `:global(...)` 后代选择器；暗色覆盖或全局动效独立写入非 scoped `<style>` 并携带明确组件语义类前缀。
- **全仓 100% AST 门禁**：递归扫描全部 `src/frontend/**/*.{vue,js}`，强制拦截原生 `<select>` / `<details>` / `<progress>`、裸 Unicode UI 图标、`<style scoped>` `:global(...)` 泄漏、业务辅字 `< 12px`、原生 `window.confirm`、非破坏性开通确认漏传 `undoable: false` 及绕过确认弹窗直调 `onConfirm()`。
- **全路由 × 7 视口几何门禁**：Playwright 实测 `1440/1280/1150/1024/768/390/320` + `844×390` 横屏的 `getBoundingClientRect()`，强制顶栏 0 重叠/0 右裁、表单单行不掉行、行内操作钮 0 右裁、移动热区 `>= 44×44px`、零 Console/Page/HTTP 错误与零外部 CDN 请求。

## Elevation & Depth · 表面纵深

| 层级 | 场景 | 浅色 | 深色 |
| --- | --- | --- | --- |
| 0 | 页面底色 | `--background` (`#fbfcfd`) | `--background` (`#090c12`) |
| 1 | 内联卡片、静止拓扑 | `--card` (`#ffffff`)、细边框、shadow-sm | `--card` (`#121720`)、低透明度亮边 |
| 2 | 吸顶拓扑、筛选条、吸底保存栏 | 高不透明度表面、描边与定向投影 | 高阶表面、亮边环与深色投影 |
| 3 | 菜单与弹层 | `--popover` (`#ffffff`)、shadow-lg | `--popover` (`#161c27`)、亮边、shadow-lg 与 dark:shadow-black/50 |

[浮动拓扑](../src/frontend/components/admin/CloudflareArchitectureDiagram.vue)（Floating Sticky Dock）与顶栏留 **8px** 呼吸缝。首帧同步测高，尺寸变动时重算，跳转使用同一偏移。缝隙和上圆角后方铺画布底色。内边距左右 16px，sm 起 20px，与下方分区对齐。视口高度不超过 480px 时，拓扑随表单滚动，跳转只避开顶栏。

吸顶时标记 `data-stuck="true"`，展开和收起均保留立体边界。边框、表面和阴影用 200ms ease-out，减弱动态效果时取消过渡。

- 浅色用 95% `--card`、1px 冷灰环（5%）和双层冷灰投影 `0 14px 32px -8px rgb(15 23 42 / 16%), 0 4px 12px -4px rgb(15 23 42 / 8%)`。
- 深色从 `--card` 提亮到 95% `--popover`，叠加 15% 白边、10% 白环与双层暗投影 `0 18px 38px -8px rgb(0 0 0 / 72%), 0 4px 14px -4px rgb(0 0 0 / 48%)`。
- [保存栏](../src/frontend/components/admin/AdminSettingsView.vue)向上投影，顶边清晰。跟随表单宽度和边距，Cloudflare 上限 1280px，其他页 880px。

## Iconography · 图标与展开

UI 图标唯一来源为 Tabler SVG。通过 [离线插件](../scripts/local-icons.js)收集完整的 `tabler:*` 字面量，按访客端与管理端分包，禁止运行时外链图标和字体。全仓严禁裸字符 UI 图标（`✓✔✕✗○●›↗ℹ⬡⚠▴▾▸▼▶▲⌃⌄🔒⇄`）。

- 折叠按钮用 `aria-expanded` 标记状态，直接子元素使用 `tabler:chevron-down` 和 `.cf-chevron`，展开时旋转 180°。复用[全局折叠动画](../src/frontend/styles/main.css)，收起时设 `inert`。禁用原生 `<details>`。
- 进度条采用圆角轨道和语义色填充，禁用原生 `<progress>`。以 `role="progressbar"`、可读名称和数值范围保留辅助技术语义，超过上限仍显示实际用量。

## Interactive vs. Static · 操作与状态

按钮明确标注 `type="button"`，具备指针、边框、悬停和键盘焦点反馈。切换态使用 `aria-pressed` 并高亮。展示胶囊保持低对比底色，数字等宽，不模拟按钮。

标准次按钮复用 `.action`，桌面单行高 36px、字号 12px，紧凑拓扑按钮至少 32px。窄屏（小于 768px）或粗指针热区至少 44px。按钮组间距 8px，允许换行，字段组间距 12px。

## 游客显隐就地配置与干净日常态交互规范（Item 133 · v4 定案）

本章节固化服务器监控列表页「游客隐藏指标」的就地配置体验、视觉克制铁律、14 项指标契约与真实出站裁剪红线，作为源码实现与双浏览器 QA 的唯一验收基线。

### 1. 干净日常监控态（`editMode === false`，铁律）

- **零配置装饰残留**：统一以 `edit = !guest && editMode` 严格门控所有配置态标记。非编辑态下，表格表头、单元格、指标芯片（`4C·x64`、价格、到期、国旗）、卡片视图、KPI 概览栏、地区筛选胶囊、展开行与详情抽屉**严禁残留任何琥珀虚线框、橙色底、删除线、淡化透明度或常驻小眼睛**。
- **异常信号零干扰**：让真实运维异常（如 `13天到期`、高负载进度条、离线节点状态）在日常巡检视图中一眼醒目，不被隐匿配置装饰喧宾夺主。
- **低调中性入口按钮**：工具栏按钮 `游客显隐配置` 在非编辑态与紧邻的 `列管理`、`游客视角` 保持完全一致的低调中性样式（`border-border bg-card`），仅在按钮内侧附等宽中性灰数字徽标（`tabular-nums`；隐藏数为 `0` 时不渲染徽标），悬停 `title` 提示当前隐藏数量与进入编辑说明（例如「已对游客隐藏 N 项指标，点击进入编辑状态」）。

### 2. 就地配置编辑态（`editMode === true`）与三路退出零跳动

- **编辑态显式激活**：点击 `游客显隐配置` 进入编辑态，按钮切换翡翠激活态（`aria-pressed` / 翡翠浅底描边与深翠文字），工具栏下方滑出精简编辑提示条（含 `展开清单` 与 `退出编辑状态`），此时才在表头、KPI 卡片、合并格双子项（`带宽` / `累计`）、格内芯片与卡片上浮现就地小眼睛（`tabler:eye` / `tabler:eye-off`）与轻柔已隐藏标记（淡琥珀虚线描边与柔和底色）。
- **三路退出 + `0.00px` 零跳动**：支持以下三种退出路径——① 点击编辑提示条内 `退出编辑状态`、② 二次点击工具栏 `游客显隐配置` 按钮、③ 无打开浮层时按 `Escape`（严格遵循 LIFO 浮层栈：优先关闭顶层 Popover / Drawer / Modal，无浮层再退出编辑态）。进出编辑态瞬间还原干净日常表，工具栏与表头坐标偏移严格 `0.00px`（徽标使用 `tabular-nums` 消除字宽变化）。
- **未保存紧凑保存条与单屏单 Primary**：存在未保存修改时退出编辑态，表格仍立即回归干净态，仅保留工具栏下方紧凑保存条（`有 N 项未保存更改 · 恢复 / 保存生效`，复用 Grid `0fr → 1fr` + `inert` 折叠动画）；保存条展示全屏唯一实心 Emerald Primary `保存生效` 按钮时，自动将 `+ 添加服务器` 降级为次按钮，严守单屏至多一个实心 Primary。

### 3. 同款轻浮层清单 + 移动端 Bottom Sheet

- **桌面轻量平铺浮层**：桌面端复刻 `ColumnManagerPopover` 的 `280px` 轻量平铺浮层（`--popover` 表面与层级 3 阴影），14 项指标一屏完整可见、零半行裁切；顶部显示已隐藏计数与关闭按钮，底部提供「开启即对游客隐藏」说明与 `全部公开` 快捷动作。
- **移动端底部抽屉（`390px` / `< 768px`）**：窄屏自动转为底部抽屉（Bottom Sheet，`role="dialog"`、`aria-modal="true"`），每条开关行触控热区 `≥ 44px`；点击遮罩背景关闭抽屉且严禁误吞抽屉内部开关点击；顶栏提供 `完成` 按钮，底栏提供 `全部公开` 与 `立即切游客视角验真`。

### 4. 工具栏防跳动与筛选分割优化（v3 定案必保）

- **卡片 ↔ 列表零偏移**：卡片视图下在工具栏保留与列表态同宽的禁用占位 `列管理` 按钮（`disabled`、`aria-disabled="true"` 并附提示「仅列表视图可调整列」），卡片与列表切换时工具栏各按钮偏移严格 `0.00px`。
- **状态｜地区自适应分割线与正交组合**：状态筛选组（`全部 / 在线 / 离线 / 即将到期`）与地区筛选组（`JP / SG / DE / US / HK` 等）之间添加浅/深双主题自适应分割线（`role="separator"`，桌面端垂直、390px 移动端水平）；状态与地区胶囊均支持再次点击反选，且支持 `状态 × 地区` 独立正交组合筛选。
- **GPU 列宽与留白**：`GPU` 列宽 `≥ 120px` 且保持充足右侧留白，严禁文本紧贴单元格右缘或出现横向挤压裁切。

### 5. 14 项全套指标键契约与合并格智能半保留

固化 14 个规范枚举键（默认全不隐藏 `[]`）：`cpuSpec`、`traffic`、`rate`、`cpuLoad`、`memory`、`disk`、`gpu`、`probes`、`location`、`connections`、`price`、`expiry`、`tags`、`system`。

| 指标键 | 展示名 | 就地编辑入口 | 游客视图表现 | 后端真实裁剪字段 |
| --- | --- | --- | --- | --- |
| `cpuSpec` | 核心数 / 型号 | `CPU` 格内 `4C·x64` 芯片 | 隐藏核数/架构/型号，保留占用率与负载，无 `--C` 空洞 | `cpu_cores`, `cpu_info`, `arch` |
| `traffic` | 流量与配额 | `周期流量` 列头、`速率/累计`「累计」芯片、`累计总流量` KPI | 移除周期流量列与累计 KPI；合并格半保留上方速率 | `net_rx`, `net_tx`, `net_rx_monthly`, `net_tx_monthly`, `traffic_limit`, `traffic_calc_type`, `reset_day`, `stats.globalNetRx/Tx` |
| `rate` | 实时带宽 | `速率/累计`「带宽」芯片、`实时上传` / `实时下载` KPI | 移除上传/下载 KPI 与按带宽排序；合并格半保留下方累计 | `net_in_speed`, `net_out_speed`, `stats.globalSpeedIn/Out` |
| `cpuLoad` | CPU 占用 | `CPU` 列头与卡片 CPU 块 | 整列、卡片 CPU 块、展开区负载与按 CPU 排序同步移除 | `cpu`, `load`, `load_avg` |
| `memory` | 内存 | `内存` 列头与卡片内存块 | 整列（含 Swap 副条）、卡片与展开区同步移除 | `ram_used`, `ram_total`, `swap_used`, `swap_total` |
| `disk` | 磁盘 | `磁盘` 列头与卡片磁盘块 | 整列（含读写速率）、卡片与展开区磁盘 I/O 同步移除 | `disk_used`, `disk_total`, `disk.*` |
| `gpu` | GPU | `GPU` 列头 | 移除 GPU 列与展开区显卡条目 | `gpu_info` |
| `probes` | 三网延迟 | `三网延迟` 列头与卡片线路条 | 整列、卡片线路条、展开区探测与按延迟排序同步移除 | `ping_ct/cu/cm`, `loss_ct/cu/cm` |
| `location` | 地区与国旗 | `节点名称` 格内国旗/地区芯片、`覆盖地区` KPI | 移除国旗、地区筛选胶囊、地区 KPI 与展开区地区；真实 IP 始终屏蔽 | `region`, `regionStats`, `ip_v4`, `ip_v6` |
| `connections` | TCP/UDP 连接 | `TCP/UDP` 列头 | 移除 TCP/UDP 列与展开区连接/进程行 | `tcp_conn`, `udp_conn`, `processes` |
| `price` | 续费价格 | `节点名称` 格内价格芯片 | 移除列表、卡片脚标与展开区计费价格 | `price`, `currency`, `billing_cycle` |
| `expiry` | 到期时间 | `节点名称` 格内到期芯片 | 移除列表、卡片脚标、展开区到期与顶部「即将到期」筛选 | `expire_date` |
| `tags` | 标签 | `标签` 列头 | 移除标签列、卡片标签胶囊、展开区标签与标签搜索匹配 | `tags` |
| `system` | 系统信息 | `系统` 列头 | 移除系统列、在线时长与展开区 OS/内核/Agent 版本 | `os`, `kernel_version`, `agent_version`, `boot_time` |

- **`速率 / 累计` 合并格智能半保留**：仅隐藏 `traffic` 时，游客列头切换为「实时速率」并彻底移除 `Σ` 累计行；仅隐藏 `rate` 时，游客列头切换为「开机累计」并彻底移除 `↑↓` 速率行（单侧隐藏时紧凑保存条内联给出温和提示「仅隐藏流量或带宽单侧时，另一侧仍可粗略估算」）；两者同时隐藏时整列彻底移除，严禁出现假 `0B` 或 `--C` 占位空洞。

### 6. 解除隐藏二次确认 + 单飞防重 + R2 静态快照生效提示

- **解除隐藏二次确认**：取消已有隐藏项使其重新对游客公开时，保存前弹出 `DangerConfirmModal` 风格确认框，明确列出即将重新公开的指标清单；仅新增隐藏项时直接提交，不增加无意义弹窗摩擦。
- **单飞防重与 R2 同步提示**：保存操作强制施加单飞防重锁（请求执行中保持 loading 态并禁用重复点击）；保存成功后弹出 Toast 温和提示：「Worker / DO 实时裁剪已生效，R2 静态游客站将在下轮同步更新」。

### 7. 游客视角 WYSIWYG 与真实出站裁剪红线

- **所见即所得验真**：工具栏一键切换 `游客视角` 即刻呈现未登录访客真实画面（顶部展示翡翠提示横幅与 `返回管理配置` 按钮，排序下拉同步隐藏已被隐藏指标对应的排序项）。
- **全链路单源白名单裁剪**：后端单源白名单裁剪必须覆盖全部游客出口——HTTP `/api/servers`、历史接口 `/api/servers/:id/history`、Durable Object WebSocket 游客广播与 R2 静态快照生成。
- **权限与配额红线**：管理员登录态（`!visitorOnly && admin`）完整免裁剪；真实公网 IP 永不进入游客负载；常态巡检与下发零新增 Cloudflare Worker 子请求、零新增 D1 写入。
