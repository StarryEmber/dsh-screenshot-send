param(
  [Parameter(Mandatory = $true)][string]$OutFile,
  [string]$ErrorFile = '',
  [string]$Hint = 'Drag to select - Double-click or Enter for full screen - Right-click or Esc to cancel',
  [string]$AutoRect = ''
)

# ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
# All localized UI text arrives through -Hint (Unicode argv), and errors are
# written to -ErrorFile as UTF-8.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type -ReferencedAssemblies @('System.Windows.Forms', 'System.Drawing') -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class SnipNative
{
    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr hWnd, int index);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();

    public static void EnableDpiAwareness()
    {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch { }
        try { SetProcessDPIAware(); } catch { }
    }

    private static string ProcessName(uint pid)
    {
        try { using (var p = Process.GetProcessById((int)pid)) return p.ProcessName ?? ""; }
        catch { return ""; }
    }

    private static IntPtr Root(IntPtr h)
    {
        if (h == IntPtr.Zero) return IntPtr.Zero;
        IntPtr r = GetAncestor(h, 2);
        return r == IntPtr.Zero ? h : r;
    }

    public static IntPtr ForegroundRoot()
    {
        return Root(GetForegroundWindow());
    }

    public static IntPtr[] CollectHideHandles(IntPtr foregroundRoot)
    {
        var list = new List<IntPtr>();
        var seen = new HashSet<IntPtr>();
        if (foregroundRoot != IntPtr.Zero && IsWindowVisible(foregroundRoot) && GetWindowTextLength(foregroundRoot) > 0)
        {
            uint pid;
            GetWindowThreadProcessId(foregroundRoot, out pid);
            string name = ProcessName(pid);
            if (!name.Equals("explorer", StringComparison.OrdinalIgnoreCase)
                && !name.Equals("Progman", StringComparison.OrdinalIgnoreCase))
            {
                list.Add(foregroundRoot);
                seen.Add(foregroundRoot);
            }
        }
        EnumWindows(delegate(IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h) || GetWindowTextLength(h) == 0) return true;
            if ((GetWindowLong(h, -20) & 0x80) != 0) return true;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (ProcessName(pid).Equals("DeepSeek Harness", StringComparison.OrdinalIgnoreCase))
            {
                IntPtr r = Root(h);
                if (r != IntPtr.Zero && IsWindowVisible(r) && seen.Add(r)) list.Add(r);
            }
            return true;
        }, IntPtr.Zero);
        return list.ToArray();
    }

    public static void Hide(IntPtr[] handles)
    {
        foreach (IntPtr h in handles) ShowWindowAsync(h, 0);
    }

    public static void Restore(IntPtr[] handles, IntPtr foregroundRoot)
    {
        foreach (IntPtr h in handles)
        {
            if (h != foregroundRoot && IsWindow(h)) ShowWindowAsync(h, 4);
        }
        if (foregroundRoot != IntPtr.Zero && IsWindow(foregroundRoot))
        {
            ShowWindowAsync(foregroundRoot, 5);
            uint pid;
            uint fgThread = GetWindowThreadProcessId(foregroundRoot, out pid);
            uint cur = GetCurrentThreadId();
            AttachThreadInput(cur, fgThread, true);
            BringWindowToTop(foregroundRoot);
            SetForegroundWindow(foregroundRoot);
            AttachThreadInput(cur, fgThread, false);
        }
        else if (handles.Length > 0 && IsWindow(handles[0]))
        {
            ShowWindowAsync(handles[0], 5);
            SetForegroundWindow(handles[0]);
        }
    }
}

public sealed class DshSnippingForm : Form
{
    private readonly Bitmap snapshot;
    private readonly string hintText;
    private Rectangle sel;
    private Point anchor;
    private bool dragging;
    private Rectangle result;
    private bool hasResult;
    private readonly SolidBrush dim = new SolidBrush(Color.FromArgb(118, 0, 0, 0));
    private readonly Pen border = new Pen(Color.FromArgb(255, 76, 186, 255), 2f);
    private readonly SolidBrush labelBg = new SolidBrush(Color.FromArgb(224, 20, 23, 28));
    private readonly SolidBrush hintBg = new SolidBrush(Color.FromArgb(224, 20, 23, 28));
    private readonly Font labelFont = new Font("Segoe UI", 10f, FontStyle.Bold, GraphicsUnit.Point);
    private readonly Font hintFont = new Font("Microsoft YaHei UI", 10.5f, FontStyle.Regular, GraphicsUnit.Point);

    public DshSnippingForm(Bitmap snapshot, Rectangle bounds, string hint)
    {
        this.snapshot = snapshot;
        this.hintText = hint ?? "";
        this.AutoScaleMode = AutoScaleMode.None;
        this.FormBorderStyle = FormBorderStyle.None;
        this.StartPosition = FormStartPosition.Manual;
        this.Bounds = bounds;
        this.TopMost = true;
        this.ShowInTaskbar = false;
        this.KeyPreview = true;
        this.Cursor = Cursors.Cross;
        this.BackColor = Color.Black;
        this.Text = "DSH Screenshot";
        this.SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.Opaque, true);
        this.UpdateStyles();
    }

    public bool HasResult { get { return hasResult; } }
    public Rectangle ResultRect { get { return result; } }

    private static Rectangle Between(Point a, Point b)
    {
        int x = Math.Min(a.X, b.X);
        int y = Math.Min(a.Y, b.Y);
        return new Rectangle(x, y, Math.Abs(a.X - b.X), Math.Abs(a.Y - b.Y));
    }

    private void Finish(Rectangle r)
    {
        Rectangle full = new Rectangle(0, 0, snapshot.Width, snapshot.Height);
        r = Rectangle.Intersect(full, r);
        if (r.Width < 1 || r.Height < 1) return;
        result = r;
        hasResult = true;
        this.DialogResult = DialogResult.OK;
        this.Close();
    }

    private void Cancel()
    {
        hasResult = false;
        this.DialogResult = DialogResult.Cancel;
        this.Close();
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        this.Activate();
        this.Focus();
    }

    protected override void OnKeyDown(KeyEventArgs e)
    {
        base.OnKeyDown(e);
        if (e.KeyCode == Keys.Escape)
        {
            e.Handled = true;
            Cancel();
        }
        else if (e.KeyCode == Keys.Enter)
        {
            e.Handled = true;
            Finish(new Rectangle(0, 0, snapshot.Width, snapshot.Height));
        }
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        base.OnMouseDown(e);
        if (e.Button == MouseButtons.Right) { Cancel(); return; }
        if (e.Button == MouseButtons.Left)
        {
            dragging = true;
            anchor = e.Location;
            sel = Rectangle.Empty;
            Invalidate();
        }
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        if (!dragging) return;
        sel = Between(anchor, e.Location);
        Invalidate();
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        base.OnMouseUp(e);
        if (e.Button != MouseButtons.Left || !dragging) return;
        dragging = false;
        Rectangle r = Between(anchor, e.Location);
        if (r.Width >= 4 && r.Height >= 4) Finish(r);
        else { sel = Rectangle.Empty; Invalidate(); }
    }

    protected override void OnDoubleClick(EventArgs e)
    {
        base.OnDoubleClick(e);
        Finish(new Rectangle(0, 0, snapshot.Width, snapshot.Height));
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics g = e.Graphics;
        g.DrawImage(snapshot, new Rectangle(0, 0, this.ClientSize.Width, this.ClientSize.Height));
        g.FillRectangle(dim, this.ClientRectangle);
        if (sel.Width > 0 && sel.Height > 0)
        {
            g.DrawImage(snapshot, sel, sel, GraphicsUnit.Pixel);
            g.DrawRectangle(border, sel.X, sel.Y, sel.Width, sel.Height);
            string size = sel.Width.ToString() + " x " + sel.Height.ToString();
            SizeF sz = g.MeasureString(size, labelFont);
            float lx = Math.Max(8f, Math.Min((float)sel.X, this.ClientSize.Width - sz.Width - 14f));
            float ly = sel.Y - sz.Height - 8f;
            if (ly < 8f) ly = sel.Y + 10f;
            g.FillRectangle(labelBg, lx - 4f, ly - 2f, sz.Width + 10f, sz.Height + 4f);
            g.DrawString(size, labelFont, Brushes.White, lx, ly);
        }
        if (hintText.Length > 0)
        {
            SizeF hs = g.MeasureString(hintText, hintFont);
            float bw = Math.Min(this.ClientSize.Width - 16f, hs.Width + 28f);
            float x = Math.Max(8f, (this.ClientSize.Width - bw) / 2f);
            float y = 18f;
            g.FillRectangle(hintBg, x, y, bw, hs.Height + 12f);
            g.DrawString(hintText, hintFont, Brushes.White, x + 14f, y + 6f);
        }
    }

    protected override void OnPaintBackground(PaintEventArgs e) { }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            dim.Dispose();
            border.Dispose();
            labelBg.Dispose();
            hintBg.Dispose();
            labelFont.Dispose();
            hintFont.Dispose();
        }
        base.Dispose(disposing);
    }
}
"@

$exitCode = 0
$form = $null
$bitmap = $null
$handles = @()
$foregroundRoot = [IntPtr]::Zero

try {
    [SnipNative]::EnableDpiAwareness()
    $foregroundRoot = [SnipNative]::ForegroundRoot()
    $handles = [SnipNative]::CollectHideHandles($foregroundRoot)
    [SnipNative]::Hide($handles)
    Start-Sleep -Milliseconds 260

    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    if ($vs.Width -lt 1 -or $vs.Height -lt 1) { throw 'No desktop bounds available' }

    $bitmap = New-Object System.Drawing.Bitmap($vs.Width, $vs.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CopyFromScreen($vs.Left, $vs.Top, 0, 0, (New-Object System.Drawing.Size($vs.Width, $vs.Height)), [System.Drawing.CopyPixelOperation]::SourceCopy)
    }
    finally {
        $graphics.Dispose()
    }

    $rect = New-Object System.Drawing.Rectangle(0, 0, 0, 0)
    if ($AutoRect -eq 'full') {
        $rect = New-Object System.Drawing.Rectangle(0, 0, $vs.Width, $vs.Height)
    }
    elseif ($AutoRect -match '^(-?\d+),(-?\d+),(\d+),(\d+)$') {
        $rect = New-Object System.Drawing.Rectangle([int]$Matches[1], [int]$Matches[2], [int]$Matches[3], [int]$Matches[4])
    }
    else {
        $form = New-Object DshSnippingForm($bitmap, $vs, $Hint)
        $dialogResult = $form.ShowDialog()
        if ($dialogResult -eq [System.Windows.Forms.DialogResult]::OK -and $form.HasResult) {
            $rect = $form.ResultRect
        }
        else {
            $exitCode = 2
        }
    }

    if ($exitCode -eq 0) {
        $rect = [System.Drawing.Rectangle]::Intersect((New-Object System.Drawing.Rectangle(0, 0, $vs.Width, $vs.Height)), $rect)
        if ($rect.Width -lt 1 -or $rect.Height -lt 1) {
            $exitCode = 2
        }
        else {
            $crop = New-Object System.Drawing.Bitmap($rect.Width, $rect.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
            $cropGraphics = [System.Drawing.Graphics]::FromImage($crop)
            try {
                $cropGraphics.DrawImage($bitmap, (New-Object System.Drawing.Rectangle(0, 0, $rect.Width, $rect.Height)), $rect, [System.Drawing.GraphicsUnit]::Pixel)
            }
            finally {
                $cropGraphics.Dispose()
            }
            try {
                $crop.Save($OutFile, [System.Drawing.Imaging.ImageFormat]::Png)
            }
            finally {
                $crop.Dispose()
            }
        }
    }
}
catch {
    $exitCode = 1
    $message = $_.Exception.Message
    if ($ErrorFile) {
        try { [System.IO.File]::WriteAllText($ErrorFile, $message, (New-Object System.Text.UTF8Encoding($false))) } catch { }
    }
    [Console]::Error.WriteLine($message)
}
finally {
    if ($form) { try { $form.Dispose() } catch { } }
    if ($bitmap) { try { $bitmap.Dispose() } catch { } }
    if ($handles.Length -gt 0) { [SnipNative]::Restore($handles, $foregroundRoot) }
}

exit $exitCode
