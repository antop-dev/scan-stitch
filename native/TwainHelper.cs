// 32비트 TWAIN 호스트. 설치된 TWAIN 드라이버(대부분 32비트 .ds)는 64비트 Electron 에 로드할 수 없어
// 별도의 x86 프로세스로 실행한다.   사용법:
//   twain-helper.exe list
//   twain-helper.exe scan <소스이름> <dpi> <밝기(-100..100)> <출력.png> <showUI:0|1>
// scan 은 진행 중에 "PROGRESS <0..100>" 줄을 stdout 으로 내보낸다.
// 결과는 stdout(UTF-8 JSON), 오류는 stderr + 종료 코드 1.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class Twain
{
    const ushort DG_CONTROL = 1, DG_IMAGE = 2;
    const ushort DAT_CAPABILITY = 1, DAT_EVENT = 2, DAT_IDENTITY = 3, DAT_PARENT = 4, DAT_PENDINGXFERS = 5,
        DAT_USERINTERFACE = 9, DAT_IMAGENATIVEXFER = 0x104, DAT_STATUS = 8;
    const ushort MSG_GET = 1, MSG_GETFIRST = 4, MSG_GETNEXT = 5, MSG_SET = 6, MSG_RESET = 7,
        MSG_XFERREADY = 0x101, MSG_CLOSEDSREQ = 0x102, MSG_CLOSEDSOK = 0x103,
        MSG_OPENDSM = 0x301, MSG_CLOSEDSM = 0x302, MSG_OPENDS = 0x401, MSG_CLOSEDS = 0x402,
        MSG_DISABLEDS = 0x501, MSG_ENABLEDS = 0x502, MSG_PROCESSEVENT = 0x601, MSG_ENDXFER = 0x701;
    const ushort TWRC_SUCCESS = 0, TWRC_XFERDONE = 6, TWRC_DSEVENT = 4, TWRC_NOTDSEVENT = 5;
    const ushort TWTY_UINT16 = 4, TWTY_BOOL = 6, TWTY_FIXED32 = 7;
    const ushort CAP_INDICATORS = 0x100B;
    const ushort ICAP_PIXELTYPE = 0x0101, ICAP_UNITS = 0x0102, ICAP_BRIGHTNESS = 0x1101,
        ICAP_XRESOLUTION = 0x1118, ICAP_YRESOLUTION = 0x1119;
    const int IDENTITY_SIZE = 156;
    const int NAME_OFFSET = 122; // TW_IDENTITY.ProductName (TW_STR32 = 34바이트)

    [DllImport("twain_32.dll", EntryPoint = "#1")]
    static extern ushort DSM_Entry(IntPtr origin, IntPtr dest, uint dg, ushort dat, ushort msg, IntPtr data);

    [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr h);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr h);
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr h);

    [DllImport("user32.dll", CharSet = CharSet.Ansi)]
    static extern IntPtr CreateWindowEx(int ex, string cls, string name, int style, int x, int y, int w, int h,
        IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG m);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG m);
    [DllImport("user32.dll")] static extern bool PostQuitMessage(int code);

    [StructLayout(LayoutKind.Sequential)]
    struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x, y; }

    static IntPtr appId = IntPtr.Zero;
    static IntPtr hwnd = IntPtr.Zero;

    static StringBuilder trace = new StringBuilder();
    static int zeroEvents = 0;
    static void Fail(string msg) { throw new Exception(msg + "\n[진단] 이벤트: " + trace + (zeroEvents > 0 ? "MSG_NULL x" + zeroEvents : "")); }

    static string ReadName(IntPtr identity)
    {
        byte[] buf = new byte[34];
        Marshal.Copy(IntPtr.Add(identity, NAME_OFFSET), buf, 0, 34);
        int n = Array.IndexOf(buf, (byte)0);
        if (n < 0) n = 34;
        return Encoding.Default.GetString(buf, 0, n);
    }

    static void WriteAnsi(IntPtr p, int offset, string s)
    {
        byte[] b = Encoding.ASCII.GetBytes(s);
        Marshal.Copy(b, 0, IntPtr.Add(p, offset), Math.Min(b.Length, 33));
    }

    static IntPtr NewAppIdentity()
    {
        IntPtr p = Marshal.AllocHGlobal(IDENTITY_SIZE);
        for (int i = 0; i < IDENTITY_SIZE; i++) Marshal.WriteByte(p, i, 0);
        Marshal.WriteInt32(p, 0, 0);                       // Id
        Marshal.WriteInt16(p, 4, 1);                       // Version.MajorNum
        Marshal.WriteInt16(p, 6, 0);                       // MinorNum
        Marshal.WriteInt16(p, 8, 0);                       // Language
        Marshal.WriteInt16(p, 10, 0);                      // Country
        WriteAnsi(p, 12, "1.0");                           // Version.Info
        Marshal.WriteInt16(p, 46, 1);                      // ProtocolMajor
        Marshal.WriteInt16(p, 48, 9);                      // ProtocolMinor
        Marshal.WriteInt32(p, 50, 3);         // DG_CONTROL | DG_IMAGE | DF_APP2
        WriteAnsi(p, 54, "ScanStitch");                    // Manufacturer
        WriteAnsi(p, 88, "ScanStitch");                    // ProductFamily
        WriteAnsi(p, 122, "ScanStitch");                   // ProductName
        return p;
    }

    static IntPtr curDs = IntPtr.Zero;
    static string StatusText()
    {
        IntPtr st = Marshal.AllocHGlobal(4);
        try
        {
            Marshal.WriteInt32(st, 0);
            ushort r = DSM_Entry(appId, curDs, DG_CONTROL, DAT_STATUS, MSG_GET, st);
            return "TWAIN 조건 코드 " + Marshal.ReadInt16(st, 0) + (curDs != IntPtr.Zero ? "(소스)" : "(관리자)") + ", status rc=" + r;
        }
        finally { Marshal.FreeHGlobal(st); }
    }

    static void OpenDsm()
    {
        if (!File.Exists(Path.Combine(Environment.GetEnvironmentVariable("windir") ?? @"C:\Windows", "twain_32.dll")))
            Fail("TWAIN 관리자(twain_32.dll)를 찾을 수 없습니다.");
        appId = NewAppIdentity();
        hwnd = CreateWindowEx(0, "STATIC", "ScanStitchTwain", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        IntPtr parent = Marshal.AllocHGlobal(4);
        Marshal.WriteInt32(parent, hwnd.ToInt32());
        ushort rc = DSM_Entry(appId, IntPtr.Zero, DG_CONTROL, DAT_PARENT, MSG_OPENDSM, parent);
        Marshal.FreeHGlobal(parent);
        if (rc != TWRC_SUCCESS) Fail("TWAIN 관리자를 열지 못했습니다. (" + StatusText() + ")");
    }

    static void CloseDsm()
    {
        IntPtr parent = Marshal.AllocHGlobal(4);
        Marshal.WriteInt32(parent, hwnd.ToInt32());
        DSM_Entry(appId, IntPtr.Zero, DG_CONTROL, DAT_PARENT, MSG_CLOSEDSM, parent);
        Marshal.FreeHGlobal(parent);
        if (hwnd != IntPtr.Zero) DestroyWindow(hwnd);
    }

    // 각 항목은 IDENTITY_SIZE 바이트 복사본
    static List<byte[]> EnumerateSources()
    {
        List<byte[]> list = new List<byte[]>();
        IntPtr id = Marshal.AllocHGlobal(IDENTITY_SIZE);
        try
        {
            ushort msg = MSG_GETFIRST;
            while (true)
            {
                ushort rc = DSM_Entry(appId, IntPtr.Zero, DG_CONTROL, DAT_IDENTITY, msg, id);
                if (rc != TWRC_SUCCESS) break;
                byte[] copy = new byte[IDENTITY_SIZE];
                Marshal.Copy(id, copy, 0, IDENTITY_SIZE);
                list.Add(copy);
                msg = MSG_GETNEXT;
            }
        }
        finally { Marshal.FreeHGlobal(id); }
        return list;
    }

    static string NameOf(byte[] identity)
    {
        IntPtr p = Marshal.AllocHGlobal(IDENTITY_SIZE);
        try { Marshal.Copy(identity, 0, p, IDENTITY_SIZE); return ReadName(p); }
        finally { Marshal.FreeHGlobal(p); }
    }

    // ---------------------------------------------------------------- 능력(capability) 설정
    static bool SetCap(IntPtr ds, ushort cap, ushort itemType, uint value)
    {
        IntPtr h = GlobalAlloc(0x42 /*GHND*/, new UIntPtr(8));
        IntPtr c = GlobalLock(h);
        Marshal.WriteInt16(c, 0, (short)itemType);
        Marshal.WriteInt32(c, 2, unchecked((int)value));
        GlobalUnlock(h);
        IntPtr capStruct = Marshal.AllocHGlobal(8);
        Marshal.WriteInt16(capStruct, 0, (short)cap);
        Marshal.WriteInt16(capStruct, 2, 5);               // TWON_ONEVALUE
        Marshal.WriteInt32(capStruct, 4, h.ToInt32());
        ushort rc = DSM_Entry(appId, ds, DG_CONTROL, DAT_CAPABILITY, MSG_SET, capStruct);
        GlobalFree(h);
        Marshal.FreeHGlobal(capStruct);
        return rc == TWRC_SUCCESS;
    }

    static uint Fix32(double v)
    {
        short whole = (short)Math.Floor(v);
        ushort frac = (ushort)((v - Math.Floor(v)) * 65536.0 + 0.5);
        return (uint)((ushort)whole | ((uint)frac << 16));
    }

    /// 장치가 허용하는 밝기 범위(없으면 -1000..1000)로 -100..100 을 환산한다
    static void SetBrightness(IntPtr ds, int percent)
    {
        double min = -1000, max = 1000;
        IntPtr capStruct = Marshal.AllocHGlobal(8);
        try
        {
            Marshal.WriteInt16(capStruct, 0, (short)ICAP_BRIGHTNESS);
            Marshal.WriteInt16(capStruct, 2, 0);
            Marshal.WriteInt32(capStruct, 4, 0);
            if (DSM_Entry(appId, ds, DG_CONTROL, DAT_CAPABILITY, MSG_GET, capStruct) == TWRC_SUCCESS)
            {
                ushort con = (ushort)Marshal.ReadInt16(capStruct, 2);
                IntPtr h = new IntPtr(Marshal.ReadInt32(capStruct, 4));
                if (con == 6 /*TWON_RANGE*/)
                {
                    IntPtr c = GlobalLock(h);
                    // ItemType(2) + Min(4) + Max(4) ... TW_FIX32 = Whole(i16) + Frac(u16)
                    min = Marshal.ReadInt16(c, 2) + (ushort)Marshal.ReadInt16(c, 4) / 65536.0;
                    max = Marshal.ReadInt16(c, 6) + (ushort)Marshal.ReadInt16(c, 8) / 65536.0;
                    GlobalUnlock(h);
                }
                GlobalFree(h);
            }
        }
        finally { Marshal.FreeHGlobal(capStruct); }
        double v = min + (percent + 100) / 200.0 * (max - min);
        SetCap(ds, ICAP_BRIGHTNESS, TWTY_FIXED32, Fix32(v));
    }

    // ---------------------------------------------------------------- DIB -> PNG
    static void SaveDib(IntPtr handle, string outPath)
    {
        IntPtr p = GlobalLock(handle);
        if (p == IntPtr.Zero) Fail("스캔 데이터를 읽지 못했습니다.");
        try
        {
            int size = (int)GlobalSize(handle).ToUInt32();
            int biSize = Marshal.ReadInt32(p, 0);
            int bits = Marshal.ReadInt16(p, 14);
            int comp = Marshal.ReadInt32(p, 16);
            int clrUsed = Marshal.ReadInt32(p, 32);
            if (clrUsed == 0 && bits <= 8) clrUsed = 1 << bits;
            int offBits = 14 + biSize + clrUsed * 4 + ((comp == 3 && biSize == 40) ? 12 : 0);
            byte[] file = new byte[14 + size];
            file[0] = (byte)'B'; file[1] = (byte)'M';
            BitConverter.GetBytes(file.Length).CopyTo(file, 2);
            BitConverter.GetBytes(offBits).CopyTo(file, 10);
            Marshal.Copy(p, file, 14, size);
            using (MemoryStream ms = new MemoryStream(file))
            using (Image img = Image.FromStream(ms))
                img.Save(outPath, ImageFormat.Png);
        }
        finally { GlobalUnlock(handle); }
    }

    // ---------------------------------------------------------------- 메모리 전송 (큰 이미지/600DPI 에서도 안정적)
    static void MemoryTransfer(IntPtr ds, string outPath, int dpi)
    {
        IntPtr info = Marshal.AllocHGlobal(48);
        for (int i = 0; i < 48; i++) Marshal.WriteByte(info, i, 0);
        // 일부 드라이버는 XFERREADY 직후 잠시 동안 SEQERROR(9)를 돌려준다 -> 준비될 때까지 기다리며 재시도
        ushort irc = 0;
        DateTime until = DateTime.UtcNow.AddSeconds(90);
        int tries = 0;
        while (true)
        {
            irc = DSM_Entry(appId, ds, DG_IMAGE, 0x101 /*IMAGEINFO*/, MSG_GET, info);
            tries++;
            if (irc == TWRC_SUCCESS) break;
            string st = StatusText();
            if (!st.Contains("조건 코드 9") || DateTime.UtcNow > until)
                Fail("스캔 이미지 정보를 가져오지 못했습니다. (rc=" + irc + ", " + st + ", 재시도 " + tries + "회)");
            PumpMessages();
            System.Threading.Thread.Sleep(250);
        }
        int width = Marshal.ReadInt32(info, 8);
        int height = Marshal.ReadInt32(info, 12);
        int bpp = Marshal.ReadInt16(info, 34);
        int pixelType = Marshal.ReadInt16(info, 38);
        int compression = (ushort)Marshal.ReadInt16(info, 40);
        Marshal.FreeHGlobal(info);
        if (compression != 0) Fail("압축된 전송 방식(" + compression + ")은 지원하지 않습니다.");
        if (bpp != 24 && bpp != 8) Fail("지원하지 않는 색상 형식입니다. (bpp=" + bpp + ", type=" + pixelType + ")");

        IntPtr setup = Marshal.AllocHGlobal(12);
        uint bufSize = 65536;
        if (DSM_Entry(appId, ds, DG_CONTROL, 6 /*SETUPMEMXFER*/, MSG_GET, setup) == TWRC_SUCCESS)
        {
            uint pref = (uint)Marshal.ReadInt32(setup, 8);
            uint max = (uint)Marshal.ReadInt32(setup, 4);
            bufSize = pref != 0 ? pref : (max != 0 ? max : bufSize);
            if (bufSize > 4 * 1024 * 1024) bufSize = 4 * 1024 * 1024;
        }
        Marshal.FreeHGlobal(setup);

        IntPtr hBuf = GlobalAlloc(0x42, new UIntPtr(bufSize));
        IntPtr buf = GlobalLock(hBuf);
        IntPtr xfer = Marshal.AllocHGlobal(40);
        int stride = (width * bpp / 8 + 3) & ~3;
        int rows = height > 0 ? height : 0;
        byte[] data = rows > 0 ? new byte[(long)stride * rows > int.MaxValue ? 1 : stride * rows] : null;
        if (data != null && data.Length == 1) Fail("이미지가 너무 큽니다. 해상도를 낮춰 주세요.");
        int y = 0;
        try
        {
            while (true)
            {
                for (int i = 0; i < 40; i++) Marshal.WriteByte(xfer, i, 0);
                Marshal.WriteInt32(xfer, 26, 9);                       // TWMF_APPOWNS | TWMF_POINTER
                Marshal.WriteInt32(xfer, 30, (int)bufSize);
                Marshal.WriteInt32(xfer, 34, buf.ToInt32());
                ushort rc = DSM_Entry(appId, ds, DG_IMAGE, 0x103 /*IMAGEMEMXFER*/, MSG_GET, xfer);
                if (rc != TWRC_SUCCESS && rc != TWRC_XFERDONE)
                    Fail("스캔 데이터 전송 중 오류가 발생했습니다. (rc=" + rc + ", " + StatusText() + ")");
                int bytesPerRow = Marshal.ReadInt32(xfer, 2);
                int cols = Marshal.ReadInt32(xfer, 6);
                int chunkRows = Marshal.ReadInt32(xfer, 10);
                int yOff = Marshal.ReadInt32(xfer, 18);
                int written = Marshal.ReadInt32(xfer, 22);
                if (chunkRows > 0 && bytesPerRow > 0 && written > 0)
                {
                    int start = yOff >= 0 && yOff + chunkRows <= (data != null ? data.Length / stride : int.MaxValue) ? yOff : y;
                    if (data == null || (start + chunkRows) * stride > data.Length)
                    {
                        // 높이를 미리 알 수 없는 경우 늘려 간다
                        int newRows = Math.Max(start + chunkRows, rows * 2);
                        Array.Resize(ref data, checked(newRows * stride));
                        rows = newRows;
                    }
                    int copy = Math.Min(bytesPerRow, stride);
                    for (int r = 0; r < chunkRows; r++)
                        Marshal.Copy(IntPtr.Add(buf, r * bytesPerRow), data, (start + r) * stride, copy);
                    y = start + chunkRows;
                    if (height > 0) ReportProgress((int)(100L * Math.Min(y, height) / height));
                }
                if (rc == TWRC_XFERDONE) break;
            }
        }
        finally
        {
            Marshal.FreeHGlobal(xfer);
            GlobalUnlock(hBuf);
            GlobalFree(hBuf);
        }
        if (y <= 0 || data == null) Fail("스캔 데이터가 비어 있습니다.");
        int finalRows = y;

        PixelFormat fmt = bpp == 24 ? PixelFormat.Format24bppRgb : PixelFormat.Format8bppIndexed;
        using (Bitmap bmp = new Bitmap(width, finalRows, fmt))
        {
            if (bpp == 8)
            {
                ColorPalette pal = bmp.Palette;
                for (int i = 0; i < 256; i++) pal.Entries[i] = Color.FromArgb(i, i, i);
                bmp.Palette = pal;
            }
            BitmapData bd = bmp.LockBits(new Rectangle(0, 0, width, finalRows), ImageLockMode.WriteOnly, fmt);
            try
            {
                for (int r = 0; r < finalRows; r++)
                {
                    int src = r * stride;
                    if (bpp == 24)
                        for (int x = 0; x < width; x++) // TWAIN 은 RGB, GDI+ 는 BGR
                        {
                            int o = src + x * 3;
                            byte t = data[o]; data[o] = data[o + 2]; data[o + 2] = t;
                        }
                    Marshal.Copy(data, src, IntPtr.Add(bd.Scan0, r * bd.Stride), Math.Min(stride, Math.Abs(bd.Stride)));
                }
            }
            finally { bmp.UnlockBits(bd); }
            bmp.SetResolution(dpi, dpi);
            bmp.Save(outPath, ImageFormat.Png);
        }
    }

    [DllImport("user32.dll")] static extern bool PeekMessage(out MSG m, IntPtr hwnd, uint min, uint max, uint remove);
    static void PumpMessages()
    {
        MSG m;
        while (PeekMessage(out m, IntPtr.Zero, 0, 0, 1))
        {
            TranslateMessage(ref m);
            DispatchMessage(ref m);
        }
    }

    static void EndTransfer(IntPtr ds)
    {
        IntPtr pend = Marshal.AllocHGlobal(8);
        Marshal.WriteInt16(pend, 0, 0); Marshal.WriteInt32(pend, 2, 0);
        DSM_Entry(appId, ds, DG_CONTROL, DAT_PENDINGXFERS, MSG_ENDXFER, pend);
        DSM_Entry(appId, ds, DG_CONTROL, DAT_PENDINGXFERS, MSG_RESET, pend);
        Marshal.FreeHGlobal(pend);
    }

    // ---------------------------------------------------------------- 스캔
    static void Scan(string sourceName, int dpi, int brightness, string outPath, bool showUi)
    {
        OpenDsm();
        IntPtr dsId = IntPtr.Zero;
        bool dsOpen = false, enabled = false;
        IntPtr ui = Marshal.AllocHGlobal(8);
        try
        {
            byte[] found = null;
            foreach (byte[] s in EnumerateSources()) if (NameOf(s) == sourceName) { found = s; break; }
            if (found == null) Fail("선택한 TWAIN 스캐너를 찾을 수 없습니다: " + sourceName);
            dsId = Marshal.AllocHGlobal(IDENTITY_SIZE);
            Marshal.Copy(found, 0, dsId, IDENTITY_SIZE);
            if (DSM_Entry(appId, IntPtr.Zero, DG_CONTROL, DAT_IDENTITY, MSG_OPENDS, dsId) != TWRC_SUCCESS)
                Fail("스캐너를 열지 못했습니다. 연결/전원을 확인하세요. (" + StatusText() + ")");
            dsOpen = true;
            curDs = dsId;

            SetCap(dsId, ICAP_UNITS, TWTY_UINT16, 0);                  // 인치
            SetCap(dsId, ICAP_PIXELTYPE, TWTY_UINT16, 2);              // RGB
            SetCap(dsId, ICAP_XRESOLUTION, TWTY_FIXED32, Fix32(dpi));
            SetCap(dsId, ICAP_YRESOLUTION, TWTY_FIXED32, Fix32(dpi));
            SetCap(dsId, 0x0001 /*CAP_XFERCOUNT*/, 3 /*INT16*/, 1);
            SetBrightness(dsId, brightness);
            // 드라이버의 진행 창을 끈다(진행률은 앱이 표시). 지원하지 않는 드라이버면 예전처럼 창이 나온다
            if (!showUi) SetCap(dsId, CAP_INDICATORS, TWTY_BOOL, 0);
            bool memMode = Environment.GetEnvironmentVariable("SCAN_NATIVE") != "1" && SetCap(dsId, 0x0103 /*ICAP_XFERMECH*/, TWTY_UINT16, 2 /*TWSX_MEMORY*/);

            Marshal.WriteInt16(ui, 0, (short)(showUi ? 1 : 0));        // ShowUI
            Marshal.WriteInt16(ui, 2, 1);                              // ModalUI
            Marshal.WriteInt32(ui, 4, hwnd.ToInt32());
            ushort rc = DSM_Entry(appId, dsId, DG_CONTROL, DAT_USERINTERFACE, MSG_ENABLEDS, ui);
            if (rc != TWRC_SUCCESS && rc != 2 /*CHECKSTATUS*/) Fail("스캔을 시작하지 못했습니다. (" + StatusText() + ")");
            enabled = true;
            trace.Append("enable rc=" + rc + " ");

            IntPtr ev = Marshal.AllocHGlobal(8);
            IntPtr msgPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(MSG)));
            DateTime deadline = DateTime.UtcNow.AddMinutes(10);
            bool ready = false, closed = false;
            try
            {
                MSG m;
                while (!ready && !closed && GetMessage(out m, IntPtr.Zero, 0, 0) > 0)
                {
                    Marshal.StructureToPtr(m, msgPtr, false);
                    Marshal.WriteInt32(ev, 0, msgPtr.ToInt32());
                    Marshal.WriteInt16(ev, 4, 0);
                    ushort r = DSM_Entry(appId, dsId, DG_CONTROL, DAT_EVENT, MSG_PROCESSEVENT, ev);
                    if (r == TWRC_DSEVENT)
                    {
                        ushort tm = (ushort)Marshal.ReadInt16(ev, 4);
                        if (tm == 0) zeroEvents++; else trace.Append("ev=0x" + tm.ToString("x") + " ");
                        if (tm == MSG_XFERREADY) ready = true;
                        else if (tm == MSG_CLOSEDSREQ || tm == MSG_CLOSEDSOK) closed = true;
                    }
                    else
                    {
                        TranslateMessage(ref m);
                        DispatchMessage(ref m);
                    }
                    if (DateTime.UtcNow > deadline) Fail("스캔 시간이 초과되었습니다.");
                }
            }
            finally { Marshal.FreeHGlobal(ev); Marshal.FreeHGlobal(msgPtr); }

            if (!ready) Fail("스캔이 취소되었습니다.");

            if (memMode)
            {
                MemoryTransfer(dsId, outPath, dpi);
                EndTransfer(dsId);
            }
            else
            {
                IntPtr hp = Marshal.AllocHGlobal(4);
                Marshal.WriteInt32(hp, 0);
                ushort xr = DSM_Entry(appId, dsId, DG_IMAGE, DAT_IMAGENATIVEXFER, MSG_GET, hp);
                string st = StatusText();
                IntPtr dib = new IntPtr(Marshal.ReadInt32(hp));
                Marshal.FreeHGlobal(hp);
                EndTransfer(dsId);
                if (xr != TWRC_XFERDONE || dib == IntPtr.Zero)
                    Fail("스캔 이미지를 받지 못했습니다. (rc=" + xr + ", " + st + ")");
                try { SaveDib(dib, outPath); }
                finally { GlobalFree(dib); }
            }
        }
        finally
        {
            if (enabled) DSM_Entry(appId, dsId, DG_CONTROL, DAT_USERINTERFACE, MSG_DISABLEDS, ui);
            if (dsOpen) DSM_Entry(appId, IntPtr.Zero, DG_CONTROL, DAT_IDENTITY, MSG_CLOSEDS, dsId);
            Marshal.FreeHGlobal(ui);
            CloseDsm();
        }
    }

    static string JsonStr(string s)
    {
        StringBuilder sb = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c < 32) sb.AppendFormat("\\u{0:x4}", (int)c);
            else sb.Append(c);
        }
        return sb.Append('"').ToString();
    }

    static int lastPercent = -1;
    static void ReportProgress(int percent)
    {
        if (percent <= lastPercent) return;
        lastPercent = percent;
        Out("PROGRESS " + percent);
    }

    static Stream stdout = Console.OpenStandardOutput();
    static void Out(string s)
    {
        byte[] b = new UTF8Encoding(false).GetBytes(s + "\n");
        stdout.Write(b, 0, b.Length);
        stdout.Flush();
    }

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            if (args.Length >= 1 && args[0] == "list")
            {
                OpenDsm();
                List<string> items = new List<string>();
                try { foreach (byte[] s in EnumerateSources()) items.Add(JsonStr(NameOf(s))); }
                finally { CloseDsm(); }
                Out("[" + string.Join(",", items.ToArray()) + "]");
                return 0;
            }
            if (args.Length >= 6 && args[0] == "scan")
            {
                Scan(args[1], int.Parse(args[2]), int.Parse(args[3]), args[4], args[5] == "1");
                Out("{\"ok\":true}");
                return 0;
            }
            throw new Exception("잘못된 인자입니다.");
        }
        catch (Exception e)
        {
            byte[] b = new UTF8Encoding(false).GetBytes(e.Message);
            using (Stream o = Console.OpenStandardError()) o.Write(b, 0, b.Length);
            return 1;
        }
    }
}
