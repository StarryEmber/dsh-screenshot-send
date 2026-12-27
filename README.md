# dsh-screenshot-send

Adds **截图发送 / Screenshot & send** to the **Add / 添加** section of the DSH composer's `+` / `/` menu. While the picker is open, the DSH window is hidden; after selecting a screen region, the cropped PNG is restored to the composer as a normal draft image attachment.

在 DSH 输入框的 **+**（或 `/`）菜单中，把 **截图发送** 放进 **添加** 栏并紧跟“文件”。截图时自动隐藏 DSH 窗口，拖动框选屏幕区域；完成后 DSH 自动恢复，截图作为待发送图片进入输入框附件栏，补文字后按 Enter 发送。

## Install

Clone this repository to a local folder, then install that folder from **Plugins → Add plugin**, or call `plugin_manager` with `install_bundle` and the absolute path of the folder.

```powershell
git clone https://github.com/StarryEmber/dsh-screenshot-send.git
```

## Files

- `index.js` — Host half: authenticated `POST /screenshot-send/capture` route and single-flight guard.
- `client.js` — Client half: `commandUi` contribution, draft image attachment staging.
- `scripts/capture.ps1` — Windows PowerShell/WinForms helper: hides DSH windows, captures the virtual desktop, shows the region picker, restores windows, writes PNG.
- `docs/DETAIL.md`, `locale/*.json`, `icon.svg` — plugin details and display metadata.

## Usage

1. Click **+** in the composer and choose **截图发送** under **添加** (or type `/screenshot` and press Enter).
2. DSH hides; drag to select a screen region. Double-click or press `Enter` to capture the whole virtual desktop; right-click or press `Esc` to cancel.
3. DSH returns with the cropped screenshot in the pending-attachments rail.

See [docs/DETAIL.md](docs/DETAIL.md) for the Chinese usage guide.

## Requirements

Windows 10/11 with Windows PowerShell 5.1 (included with Windows). No extra dependencies.

## Notes

The Add section is hard-coded in DSH's `ui-commands`, so the client half wraps the internal `/` `command` source's empty-query candidate list only to move this row next to 文件. The action, search, and availability still come from the official `commandUi.register` contribution. If a future DSH release changes that internal structure, the row may fall back to the Commands section while the screenshot feature keeps working.

## License

MIT
