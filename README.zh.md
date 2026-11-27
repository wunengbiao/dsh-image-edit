# dsh-image-edit

DeepSeek Harness 插件：点击输入框里的图片缩略图，直接打开标注编辑器（参考 Claude Desktop 的图片编辑体验），画完保存，编辑后的图片替换原附件，随消息一起发送。

![icon](icon.svg)

## 功能

- **点击即编辑**：输入框中已上传完成的图片，点击缩略图打开全屏编辑器（不再是单纯的原图预览）。
- **标注工具**：画笔、直线、箭头、矩形、椭圆、序号（自动编号 ①②③）、马赛克（拖动时显示虚线框预览，松开后应用像素化）、文字（单行输入，输入框宽度随文字长度自适应；选中文字工具时工具条显示字号：小 / 中 / 大 / 特大）。
- **颜色 / 粗细**：8 色快捷调色板；三档笔画粗细，文字字号随档位缩放。
- **撤销 / 重做 / 清空**：完整历史栈，支持 Ctrl/Cmd+Z、Ctrl/Cmd+Shift+Z、Ctrl/Cmd+Y。
- **保存替换**：按原始分辨率扁平化导出，通过 composer 自身的 intake 重新上传；新附件确认进入后才移除旧附件，不会丢图。
- **保留原生体验**：上传进度、失败重试、Host 拒绝提示、普通文件卡片、拖放遮罩、横向滚动箭头全部保留。
- 缩放按物理像素计算：100% = 1 图像像素对应 1 屏幕像素，小图不放大、不发虚；仅当超出可用区域时等比缩小，缩放后不侵占桌面窗口顶部 title 栏。左上角显示当前比例。
- 深色 / 浅色主题自适应；中文 / 英文界面（跟随 GUI 语言）。

## 截图

编辑已标注的图片（可再次打开继续标注）：

![编辑器](docs/qa-edited-reopen.png)

形状菜单（折叠在单一按钮内，无下拉箭头）：

![形状菜单](docs/qa-folded-menu.png)

字号选择（选中文字工具时出现）：

![字号](docs/qa-font-picker.png)

马赛克拖动预览（虚线框，松开后应用像素化）：

![马赛克](docs/qa-redact-drag.png)

## 安装

```
plugin_manager action=install_bundle target=/绝对路径/dsh-image-edit
```

或 CLI：

```
dsh plugin --profile desktop add link:/绝对路径/dsh-image-edit
```

插件目录安装是链接，改代码刷新页面即生效。安装后刷新 Web GUI。

## 使用

1. 在输入框粘贴 / 拖入 / 选择一张图片，等待上传完成。
2. 点击缩略图 → 编辑器打开。
3. 用底部工具条标注；形状按钮带下拉菜单（直线 / 箭头 / 矩形 / 椭圆 / 序号 / 马赛克）。
4. **保存**：编辑后的图片作为新附件替换原图；**×** 或 Esc 放弃修改。

## 配置

`cordis.patch.yml` 默认值：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| format | png | 导出格式：png / webp / jpeg（jpeg 自动铺白底） |

在 profile 的 cordis.patch.yml 覆盖：

```yaml
- id: dsh-image-edit
  config: { format: webp }
```

## 实现

- 通过 `conversation.input.attachments` slot（single，最低优先级渲染）接管附件栏，priority -100。
- 编辑器为纯浏览器 canvas 实现，矢量标注对象 + 历史栈，保存时扁平化导出。
- Host 半区只提供 `/dsh-image-edit/config.json` 配置端点。

## 限制

- 编辑后的图片会追加到附件列表末尾（composer 公开 API 为 add/remove，无法原位替换）；单图场景无感知。
- 导出为位图，标注不可再次分离编辑（可重新打开编辑器继续画）。
