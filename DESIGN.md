---
name: 'CFSM Emerald Light Gen-2'
title: 'CFSM Emerald Light Gen-2'
version: 1.0.0
colors:
  primary: '#059669'
  on-primary: '#000000'
  primary-hover: '#06ad79'
  secondary: '#5b5f62'
  accent: '#f59e0b'
  neutral: '#f8f9fa'
  surface: '#1e293b'
  on-surface: '#f8fafc'
  on-surface-variant: '#94a3b8'
  surface-dim: '#0f172a'
  surface-container: '#334155'
  background: '#0f172a'
  text-primary: '#f8fafc'
  text-secondary: '#94a3b8'
  text-muted: '#64748b'
  border: '#334155'
  outline: '#334155'
  border-subtle: '#1e293b'
  error: '#ef4444'
  success: '#10b981'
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
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: 'Geist'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  label-sm:
    fontFamily: 'Geist'
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.5
rounded:
  sm: 2px
  DEFAULT: 4px
  md: 6px
  lg: 8px
  xl: 12px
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
    timingFunction: ease-out
  standard:
    duration: 250ms
    timingFunction: ease-in-out
---

# CFSM Emerald Light Gen-2

唯一设计源为 [Google Stitch 项目](https://stitch.google.com/projects/12759568053391743449)。上方保留项目的颜色、Geist 字阶、圆角、间距与动效。管理端通过 [主题样式](src/frontend/styles/main.css) 适配浅深模式，禁止组件自行决定页面底色。

| CSS 变量 | 浅色 OKLCH | 深色 OKLCH | 用途 |
| --- | --- | --- | --- |
| --background | 0.99 0.002 247 | 0.135 0.008 265 | 页面和输入底色 |
| --card | 1 0 0 | 0.185 0.009 265 | 卡片和次按钮 |
| --foreground | 0.145 0.008 265 | 0.97 0.004 260 | 正文 |
| --muted-foreground | 0.51 0.014 265 | 0.68 0.014 265 | 常驻说明 |
| --border | 0.915 0.006 260 | 1 0 0 / 10% | 分隔与描边 |

## 管理端组件

沿 8px 网格排布，控件间距 8px，区块内边距 16–24px。Geist 正文 14–16px，说明至少 12px，紧凑拓扑内的标记可缩小。反馈使用 150ms ease-out，布局过渡约 250ms ease-in-out，尊重减弱动态效果偏好。

- 单屏最多一个实心主按钮，使用 rounded-lg bg-emerald-600。次按钮用 action、rounded-lg border border-border bg-card。输入用 setting-input、rounded-lg border border-input bg-background，保留键盘焦点环。
- Switch 用 rounded-full 翡翠胶囊表示功能开关。StitchCheckbox 用 rounded-md、白色勾和原生键盘语义，适用于确认与多选。SegmentedControl 处理互斥选项和方向键导航。
- CollapsibleSection 用 rounded-xl border border-border bg-card，Grid 0fr 到 1fr，收起时 inert，箭头同步旋转。真实业务依赖用 LockedControlGuard 解释原因和下一步，令牌缺权允许先配置。
- DependencyChips 用 text-xs 标识依赖，体检统一 rounded-xl border 状态卡。Emerald、Amber、Rose 搭配图标与文字表达就绪、待处理和拒绝，深色用浅前景。
- SecretField 仅显示已保存凭据的首尾掩码，敏感字段使用 write-only。DdnsDomainTagInput 负责多域名分隔、校验和标签删除。
- DangerConfirmModal 集中管理危险操作、影响说明和输入确认。StorageMeter 用 text-xs tabular-nums 展示容量与告警。字段帮助用 hint 常驻展示，禁止问号悬浮提示。
