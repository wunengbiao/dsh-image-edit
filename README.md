# dsh-image-edit

DeepSeek Harness plugin: click an image thumbnail in the composer to open a
Claude Desktop-style annotation editor. Save, and the edited image replaces
the draft attachment before you send.

[中文说明](README.zh.md)

## Features

- Edit-on-click for ready image attachments (instead of the plain lightbox).
- Tools: pen, line, arrow, rectangle, ellipse, numbered step, redact
  (pixelate), text.
- 8-color palette + custom color picker; three stroke widths.
- Undo / redo / clear with keyboard shortcuts.
- Save flattens at original resolution and swaps the attachment through the
  composer's own intake; the original is removed only after the replacement
  is admitted.
- Keeps the shipped rail behavior: upload progress, retry, refusal tooltips,
  file cards, drop overlay, paging arrows.
- Dark / light theme aware; zh / en UI.

## Screenshots

Editing an already-annotated image (re-open to keep drawing):

![editor](docs/qa-edited-reopen.png)

The folded shape menu (no dropdown caret):

![shape menu](docs/qa-folded-menu.png)

Font size picker, shown while the text tool is active:

![font size](docs/qa-font-picker.png)

Redact drag preview (dashed frame; pixelation lands on release):

![redact](docs/qa-redact-drag.png)

## Install

```
plugin_manager action=install_bundle target=/abs/path/dsh-image-edit
```

or CLI:

```
dsh plugin --profile desktop add link:/abs/path/dsh-image-edit
```

Directory installs are links: edit code, refresh the page. Refresh the Web
GUI after installing.

## Config

| field | default | meaning |
| --- | --- | --- |
| format | png | export format: png / webp / jpeg (jpeg gets a white matte) |

## Tests

```
npm test
```
