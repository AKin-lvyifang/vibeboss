# 用料识别表

查三处：依赖清单（`package.json` 等）、组件库配置文件、全局样式入口。只读不改。

## 组件库

| 看到什么 | 说明项目用 | 配套 Skill |
| --- | --- | --- |
| 根目录有 `components.json`，源码里有 `components/ui/` | shadcn/ui（`components.json` 里 `style` 以 `base-` 开头，或依赖里有 Base UI，说明底层是 Base UI；否则是 Radix） | `shadcn` |
| 依赖里有 `@base-ui-components/react` 或 `@base-ui/react` | Base UI 基础组件 | 无，读官方文档；配 shadcn 时按 `shadcn` |
| 依赖里有 `@radix-ui/react-*` 或 `radix-ui` | Radix 基础组件 | 无，读官方文档 |
| `components.json` 的 registries 里有 `@magicui`，或源码里有 `components/magicui/` | Magic UI | `magic-ui` |
| `antd`、`@ant-design/*` | Ant Design | 读官方文档 |
| `@mui/material` | MUI | 读官方文档 |
| `@chakra-ui/react`、`@mantine/core`、`@heroui/react`、`@headlessui/react` | 对应的库 | 读官方文档 |
| `element-plus`、`naive-ui`、`vant`、`ant-design-vue` | Vue 系组件库 | 读官方文档 |
| `daisyui`、`flowbite` | 基于 Tailwind 的组件类 | 读官方文档 |
| 以上都没有，但有成组的自写组件目录 | 项目自己的组件库 | 读项目里的组件源码和现有用法 |

## 样式方案

| 看到什么 | 说明项目用 |
| --- | --- |
| 依赖里有 `tailwindcss`，有 `tailwind.config.*` 或样式入口里有 `@import "tailwindcss"` | Tailwind；变量在配置文件或 `@theme` 块里 |
| 全局样式里有成组的 `--xxx` 变量 | CSS 变量；这里就是颜色、间距、圆角的定义处 |
| `*.module.css`、`styled-components`、`@emotion/*`、`sass` | 对应的写法，照现有文件的习惯写 |

## 图标库

| 看到什么 | 说明项目用 |
| --- | --- |
| `lucide-react`、`lucide-vue-next`、`lucide` | Lucide |
| `@phosphor-icons/*` | Phosphor |
| `@heroicons/*` | Heroicons |
| `@tabler/icons-*` | Tabler |
| `@remixicon/*`、`remixicon` | Remix Icon |
| `@iconify/*` | Iconify（再看实际用的是哪个图标集） |
| `@ant-design/icons`、`@mui/icons-material` | 随组件库自带的图标 |

品牌和平台 Logo 不属于功能图标，装了 `simple-icons` Skill 时按它找。

## 动效

| 看到什么 | 说明项目用 | 配套 Skill |
| --- | --- | --- |
| `motion`、`framer-motion` | Motion | 读官方文档 |
| `gsap` | GSAP | `gsap-core` 等 gsap 系列 |
| 都没有 | 纯 CSS 过渡 | `transitions-dev` |

## 默认用料

新项目或项目没有组件库时：

- 组件：shadcn/ui，基础组件选 Base UI
- 样式：Tailwind，颜色和圆角走 shadcn 的语义变量
- 图标：Lucide
- 动效：先用 CSS 过渡，确有需要再加 Motion

## 交付说明里的用料写法

```
用料：组件库 shadcn/ui（Base UI）· 风格 项目设计规范 v3 · 图标 Lucide
新增依赖：无　新写组件：PlanCard
```
