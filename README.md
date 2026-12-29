# dsh-screenshot-send

Adds a round **screenshot button** to the DSH composer tool row (right after the `+` trigger and before the permission chip), plus **截图发送 / Screenshot & send** in the **Add / 添加** section of the composer's `+` / `/` menu. While the picker is open, the DSH window is hidden; after selecting a screen region, the cropped PNG is restored to the composer as a normal draft image attachment.

在 DSH 输入框左下角、**+** 按钮和权限选择（如“完全权限”）之间增加一个圆形截图按钮；同时保留 **+**（或 `/`）菜单 **添加** 栏里的 **截图发送** 项（紧跟“文件”）。截图时自动隐藏 DSH 窗口，拖动框选屏幕区域；完成后 DSH 自动恢复，截图作为待发送图片进入输入框附件栏，补文字后按 Enter 发送。

## Install

Clone this repository to a local folder, then install that folder from **Plugins → Add plugin**, or call `plugin_manager` with `install_bundle` and the absolute path of the folder.

```powershell
git clone https://github.com/StarryEmber/dsh-screenshot-send.git
```

## Files

- `index.js` — Host half: authenticated `POST /screenshot-send/capture` route, single-flight guard, and the warm resident PowerShell helper (with one-shot fallback).
- `client.js` — Client half: direct composer button (`conversation.input.left`), `commandUi` contribution, draft image attachment staging.
- `scripts/capture.ps1` — Windows PowerShell/WinForms helper: one-shot mode plus a `-Server` resident mode (compile once, then answer capture commands over stdin) that hides DSH windows, captures the virtual desktop, shows the region picker, restores windows, and writes PNG.
- `docs/DETAIL.md`, `locale/*.json`, `icon.svg` — plugin details and display metadata.

## Usage

1. Click the round screenshot button between **+** and the permission chip in the composer, or choose **截图发送** under **添加** in the **+** menu (or type `/screenshot` and press Enter).
2. DSH hides; drag to select a screen region. Double-click or press `Enter` to capture the whole virtual desktop; right-click or press `Esc` to cancel.
3. DSH returns with the cropped screenshot in the pending-attachments rail.

See [docs/DETAIL.md](docs/DETAIL.md) for the Chinese usage guide.

## Requirements

Windows 10/11 with Windows PowerShell 5.1 (included with Windows). No extra dependencies.

## Performance

- The Host starts one resident PowerShell helper when the plugin loads. It compiles the C# picker (`Add-Type`), loads WinForms and warms their JIT once, then waits for capture commands over stdin — so a click no longer pays PowerShell startup or the C# compilation (previously ~2.0–2.4 s per capture on the test machine, now ~0.4–0.6 s for a full-screen capture including the PNG write).
- After hiding the DSH windows the helper polls their real visibility and then settles for 150 ms so DWM has presented the desktop beneath them (35, 65 and 95 ms were too tight on some machines, leaving a ghost of the DSH window in the snapshot) instead of the old fixed 260 ms sleep.
- DSH is restored as soon as the selection finishes, before the PNG encode, so the window returns immediately; the cropped image then lands in the composer.
- If the warm helper cannot start, times out during warm-up, or dies, the Host automatically falls back to spawning `capture.ps1` once — capture keeps working exactly as before. Plugin unload or app exit disposes the helper.
- Cost: one idle `powershell.exe` process (tens of MB of RAM) for as long as DSH runs with the plugin enabled.

## Notes

The Add section is hard-coded in DSH's `ui-commands`, so the client half wraps the internal `/` `command` source's empty-query candidate list only to move this row next to 文件. The action, search, and availability still come from the official `commandUi.register` contribution. If a future DSH release changes that internal structure, the row may fall back to the Commands section while the screenshot feature keeps working.

The composer button itself registers through the official `conversation.input.left` slot. Because DSH renders the permission/plan group before that slot, the client half adds two scoped `order` rules inside `[data-composer-card]` so the button appears immediately after `+` and before the permission chip, pushing the slot's other entries (such as the agent-preset chip) back after the permission group. If a future DSH release changes that DOM structure the rules simply stop matching, and the button keeps working at the official `conversation.input.left` position instead of breaking.

## License

MIT
