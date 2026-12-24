---
name: Second Brain
description: 一张安静、可追溯、会生长的本地学习书桌
colors:
  ink-strong: "oklch(24% 0.018 156)"
  ink: "oklch(34% 0.016 156)"
  ink-muted: "oklch(53% 0.014 156)"
  paper-canvas: "oklch(96.6% 0.012 86)"
  paper-deep: "oklch(93.8% 0.015 84)"
  paper-surface: "oklch(98.4% 0.009 88)"
  hairline: "oklch(87.6% 0.016 85)"
  provenance-green: "oklch(47% 0.095 158)"
  provenance-green-hover: "oklch(41% 0.091 158)"
  provenance-green-soft: "oklch(91.5% 0.038 155)"
  memory-amber: "oklch(60% 0.095 63)"
  danger: "oklch(52% 0.15 29)"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Display, PingFang SC, system-ui, sans-serif"
    fontSize: "34px"
    fontWeight: 680
    lineHeight: 1.12
    letterSpacing: "-0.045em"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Display, PingFang SC, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 680
    lineHeight: 1.2
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 650
    lineHeight: 1.35
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.75
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 720
    lineHeight: 1.3
    letterSpacing: "0.13em"
rounded:
  xs: "6px"
  sm: "9px"
  md: "13px"
  lg: "18px"
spacing:
  xs: "5px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  section: "34px"
components:
  button-primary:
    backgroundColor: "{colors.provenance-green}"
    textColor: "{colors.paper-surface}"
    rounded: "{rounded.sm}"
    padding: "10px 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.provenance-green-hover}"
    textColor: "{colors.paper-surface}"
    rounded: "{rounded.sm}"
  input-search:
    backgroundColor: "{colors.paper-surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0 20px"
    height: "64px"
  nav-active:
    backgroundColor: "{colors.provenance-green-soft}"
    textColor: "{colors.provenance-green-hover}"
    rounded: "{rounded.sm}"
---

# Design System: Second Brain

## Overview

**Creative North Star: "安静的学习书桌"**

Second Brain不是一个以 AI 为中心的聊天壳，而是一张长期使用的个人学习书桌：纸张般温暖的底色承载原文，克制的墨绿只提示来源与行动，琥珀色只标记正在形成的记忆。界面保持编辑式秩序和适中的信息密度，让论文、中文文章与英文术语都能被长时间阅读。

交互应当 calm、precise、companionable。AI 和旧知识待在原文两侧，不争夺中心；所有写入、合并与学习完成都由用户确认。系统明确拒绝通用 AI 聊天产品、无穷同质卡片、紫色渐变、霓虹、默认暗黑未来主义、装饰性玻璃拟态、巨型力导向图、自动改写知识，以及打卡式生产力焦虑。

**Key Characteristics:**

- 原文始终占据学习工作区的视觉中心。
- 大块留白与细分隔线组织内容，容器不滥用卡片化。
- 单一墨绿表达行动与可追溯性，琥珀色表达记忆。
- 三栏学习区强调“旧知识—原文—陪读 AI”的稳定空间关系。
- 状态变化简短、可撤销或需确认，并尊重 reduced motion。

## Colors

色彩来自旧书页、墨水和植物标本：暖、低饱和、长期阅读友好。

### Primary

- **溯源墨绿** (`oklch(47% 0.095 158)`): 主按钮、品牌标记、可点击的来源线索与少量重点状态；任何屏幕都不应成为大面积绿块。
- **深墨绿** (`oklch(41% 0.091 158)`): hover、active 与高对比文字状态。
- **新叶浅绿** (`oklch(91.5% 0.038 155)`): 当前导航、轻提示和关联知识的低权重底色。

### Secondary

- **记忆琥珀** (`oklch(60% 0.095 63)`): 学习次数、知识序号、引用选择等“记忆正在形成”的语义，不替代主操作色。

### Neutral

- **浓墨** (`oklch(24% 0.018 156)`): 大标题和最重要正文。
- **正文墨** (`oklch(34% 0.016 156)`): 正文、按钮与常规信息。
- **淡墨** (`oklch(53% 0.014 156)`): 元数据、说明和次级标签。
- **书页** (`oklch(96.6% 0.012 86)`): 主画布。
- **页边** (`oklch(93.8% 0.015 84)`): 导航轨与低层级区域。
- **新纸** (`oklch(98.4% 0.009 88)`): 输入框与少量抬升表面。
- **铅线** (`oklch(87.6% 0.016 85)`): 1px 边界、分隔线和静态轮廓。

### Named Rules

**The Ten Percent Green Rule.** 溯源墨绿在单屏中的可见面积控制在约 10% 内；它的稀少让来源和主操作保持可信。

## Typography

**Display Font:** SF Pro Display / PingFang SC（系统回退）

**Body Font:** SF Pro Text / PingFang SC（系统回退）

**Label/Mono Font:** 系统界面字体；快捷键使用系统等宽呈现

**Character:** 使用 macOS 原生字体栈，让中英文技术内容自然共存。标题紧凑、有编辑感；正文宽松，适合长时间阅读。

### Hierarchy

- **Display** (680, 34px, 1.12): 首页问句和一级页面标题；负字距仅用于短标题。
- **Headline** (680, 24px, 1.2): 阅读标题、知识卡标题和重要确认面板。
- **Title** (650, 16px, 1.35): 列表主项、模块标题与按钮组标题。
- **Body** (400, 14px, 1.75): 文章、AI 讲解与知识正文；阅读列约 68–76ch。
- **Label** (720, 11px, 0.13em): eyebrow 与状态标签；中文不强制全大写，英文可使用 uppercase。

### Named Rules

**The Reading Comes First Rule.** 任何辅助面板的字号和对比度都不得压过原文标题与正文。

## Elevation

系统以色调分层和 1px 铅线为主，默认表面保持平坦。阴影只用于真正离开文档流的悬浮知识卡、确认面板、Toast，以及有明确焦点的全局搜索；它是状态提示，不是装饰。

### Shadow Vocabulary

- **Floating Memory** (`0 18px 60px oklch(24% 0.02 156 / 0.16), 0 2px 9px oklch(24% 0.02 156 / 0.08)`): 悬浮知识卡、完成学习面板和 Toast。
- **Quiet Focus** (`0 0 0 4px oklch(76% 0.08 158 / 0.15), 0 8px 28px oklch(35% 0.02 85 / 0.06)`): 获得输入焦点的全局搜索。
- **Brand Lift** (`0 6px 16px oklch(36% 0.07 158 / 0.16)`): 仅品牌标记。

### Named Rules

**The Flat-by-Default Rule.** 静态内容不靠阴影彼此区分；先用留白、底色和 1px 分隔线。

## Components

### Buttons

- **Shape:** 克制的圆角矩形（9px）；图标按钮可使用 6–9px。
- **Primary:** 溯源墨绿底、新纸色文字、40px 高、10px 16px 内距；一个局部最多一个主按钮。
- **Hover / Focus:** hover 使用深墨绿；focus-visible 使用 3px 半透明绿轮廓和 2px offset。
- **Secondary / Ghost:** 新纸或透明底、1px 铅线；不通过额外阴影竞争注意力。

### Chips

- **Style:** 6–9px 圆角、浅绿或暖纸底、淡墨文字；用来表达别名、状态和关系。
- **State:** 选中态同时改变底色、文字和图标，不能仅靠颜色编码。

### Cards / Containers

- **Corner Style:** 普通容器 9–13px，浮层 18px。
- **Background:** 书页、新纸、页边三层；连续列表优先用行和分隔线，不拆成卡片墙。
- **Shadow Strategy:** 仅浮层使用 Floating Memory。
- **Border:** 1px 铅线；不要使用粗彩色左边框。
- **Internal Padding:** 常规 16–24px，密集列表 12–16px。

### Inputs / Fields

- **Style:** 新纸底、1px 铅线、9–13px 圆角；全局搜索是唯一 64px 高的大输入。
- **Focus:** 边界转为溯源墨绿，并出现 Quiet Focus。
- **Error / Disabled:** 错误使用 danger 色并保留文字说明；disabled 同时降低不透明度且禁用指针。

### Navigation

78px 固定左轨承载四个核心去向。默认淡墨、hover 使用页边暖色、active 使用新叶浅绿与深墨绿；标签始终显示，不依赖图标猜测。学习工作区不再加入第二层全局导航。

### Three-pane Learning Workspace

左栏只给少量旧知识，中央保留原网页或离线正文，右栏只在用户提问时响应。知识命中在正文中使用可点击标记；完整知识卡以 Floating Memory 悬浮，来源轨迹能精确回到旧摘录。

## Do's and Don'ts

### Do:

- **Do** 保持原文在学习工作区中心，并让 AI 与记忆作为两侧支持。
- **Do** 使用书页、新纸、页边和 1px 铅线建立层级。
- **Do** 把溯源墨绿限制在主操作、焦点、来源和当前状态。
- **Do** 让所有知识写入、合并、补充和学习完成经过明确确认。
- **Do** 为图标按钮提供文字标签或 tooltip，并保持核心流程可键盘操作。
- **Do** 保留来源摘录、位置、日期、版本与学习次数。

### Don't:

- **Don't** 做“Generic AI chat products where the source disappears behind a conversation”；原文不能消失在聊天后面。
- **Don't** 做“Note-taking dashboards made from endless identical cards”；连续信息优先使用列表和分隔线。
- **Don't** 使用紫色渐变、霓虹、默认暗黑未来主义或装饰性玻璃拟态。
- **Don't** 把巨型力导向图作为主导航；关系图只能是按需的局部视图。
- **Don't** 自动总结或修改知识，绕过用户确认。
- **Don't** 使用连续打卡、生产力羞耻或通知驱动的嘈杂复习。
- **Don't** 在静态容器上堆叠阴影，也不要用大面积墨绿制造“科技感”。
