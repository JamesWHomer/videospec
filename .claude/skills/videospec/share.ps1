# Holds renders back on Windows, for share.mjs. It reads lines "limit|run|hold": a percentage of the graphics
# card, and process numbers with spaces between ("!" after one somebody is waiting for). Each stands for the
# process and everything it started. When the input ends, videospec has gone, and what it was rendering goes too.
# Their real use of the card is measured four times a second, with the counters Task Manager uses. They are stopped in
# short slices only while that use would pass the limit, so work on the processor is never slowed down by it.
$code = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

public static class Share {
  [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr h);
  [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint code);
  [DllImport("kernel32.dll")] static extern bool SetPriorityClass(IntPtr h, uint c);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long born, out long died, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint what, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr s, ref Entry e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr s, ref Entry e);
  [DllImport("gdi32.dll")] static extern int D3DKMTSetProcessSchedulingPriorityClass(IntPtr h, int c);
  [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhOpenQueryW(string source, IntPtr user, out IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
  [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
  [DllImport("pdh.dll")] static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, out uint count, IntPtr items);

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Entry { public uint Size, Usage; public int Pid; public IntPtr Heap; public uint Module, Threads; public int Parent; public int Priority; public uint Flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name; }

  // An open handle keeps Windows from giving the number to another program, so a known one is always the right one.
  class Proc { public int Pid; public long Born; public IntPtr H; public bool Off; public int Class = 2; }

  static readonly Dictionary<int, Proc> known = new Dictionary<int, Proc>();
  static volatile string line = "100||";
  static volatile bool ended;
  static IntPtr query, counter;

  static Proc Know(int pid) {
    Proc p;
    if (known.TryGetValue(pid, out p)) return WaitForSingleObject(p.H, 0) == 258 ? p : null;
    IntPtr h = OpenProcess(0x0800 | 0x0200 | 0x1000 | 0x100000 | 1, false, pid); // suspend, set information, query, wait, end
    long born, a, b, c;
    if (h == IntPtr.Zero) return null;
    if (!GetProcessTimes(h, out born, out a, out b, out c)) { CloseHandle(h); return null; }
    p = new Proc { Pid = pid, Born = born, H = h };
    known[pid] = p;
    return p;
  }

  static List<Proc> Tree(List<int> roots, Dictionary<int, List<int>> under) {
    List<Proc> all = new List<Proc>();
    HashSet<int> seen = new HashSet<int>();
    foreach (int root in roots) {
      Proc r = Know(root);
      if (r == null || !seen.Add(root)) continue;
      int at = all.Count;
      all.Add(r);
      for (; at < all.Count; at++) {
        List<int> kids;
        if (!under.TryGetValue(all[at].Pid, out kids)) continue;
        foreach (int k in kids) {
          if (seen.Contains(k)) continue;
          bool had = known.ContainsKey(k);
          Proc p = Know(k);
          if (p == null) continue;
          if (p.Born < all[at].Born) { if (!had) { known.Remove(k); CloseHandle(p.H); } continue; } // the number of its parent was used before
          seen.Add(k);
          all.Add(p);
        }
      }
    }
    return all;
  }

  static Dictionary<int, List<int>> Parents() {
    Dictionary<int, List<int>> under = new Dictionary<int, List<int>>();
    IntPtr s = CreateToolhelp32Snapshot(2, 0);
    Entry e = new Entry();
    e.Size = (uint)Marshal.SizeOf(typeof(Entry));
    for (bool ok = Process32FirstW(s, ref e); ok; ok = Process32NextW(s, ref e)) {
      List<int> kids;
      if (!under.TryGetValue(e.Parent, out kids)) under[e.Parent] = kids = new List<int>();
      kids.Add(e.Pid);
    }
    CloseHandle(s);
    return under;
  }

  static void Stop(Proc p) { if (!p.Off) { NtSuspendProcess(p.H); p.Off = true; } }
  static void Go(Proc p) { if (p.Off) { NtResumeProcess(p.H); p.Off = false; } }
  static void Turn(Proc p, int c) { if (p.Class != c) { SetPriorityClass(p.H, c == 0 ? 0x40u : 0x20u); D3DKMTSetProcessSchedulingPriorityClass(p.H, c); p.Class = c; } }

  // How much of the card these use now, 0 to 1: the busiest of its engines, with what each of them does there added up.
  static double Use(List<Proc> of) {
    if (query == IntPtr.Zero || PdhCollectQueryData(query) != 0) return 0;
    uint size = 0, count;
    PdhGetFormattedCounterArrayW(counter, 0x9200, ref size, out count, IntPtr.Zero);
    if (size == 0) return 0;
    HashSet<string> mine = new HashSet<string>();
    foreach (Proc p in of) mine.Add(p.Pid.ToString());
    IntPtr b = Marshal.AllocHGlobal((int)size + 4096);
    double most = 0;
    size += 4096;
    if (PdhGetFormattedCounterArrayW(counter, 0x9200, ref size, out count, b) == 0) {
      Dictionary<string, double> engines = new Dictionary<string, double>();
      for (int i = 0; i < count; i++) {
        IntPtr item = new IntPtr(b.ToInt64() + i * 24L);
        if (Marshal.ReadInt32(item, 8) > 1) continue;
        string name = Marshal.PtrToStringUni(Marshal.ReadIntPtr(item)); // pid_123_luid_..._eng_0_engtype_3D
        int end = name.IndexOf('_', 4);
        if (end < 0 || !mine.Contains(name.Substring(4, end - 4))) continue;
        double was;
        string engine = name.Substring(end);
        engines.TryGetValue(engine, out was);
        engines[engine] = was + BitConverter.Int64BitsToDouble(Marshal.ReadInt64(item, 16));
        most = Math.Max(most, engines[engine]);
      }
    }
    Marshal.FreeHGlobal(b);
    return most / 100;
  }

  static List<int> Numbers(string s, HashSet<int> waited) {
    List<int> all = new List<int>();
    foreach (string x in s.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries)) {
      int pid = int.Parse(x.TrimEnd('!'));
      all.Add(pid);
      if (x.EndsWith("!") && waited != null) waited.Add(pid);
    }
    return all;
  }

  public static void Run() {
    timeBeginPeriod(1);
    if (PdhOpenQueryW(null, IntPtr.Zero, out query) != 0 || PdhAddEnglishCounterW(query, "\\GPU Engine(*)\\Utilization Percentage", IntPtr.Zero, out counter) != 0) query = IntPtr.Zero;
    Thread reader = new Thread(delegate() { string l; while ((l = Console.In.ReadLine()) != null) line = l; ended = true; });
    reader.IsBackground = true;
    reader.Start();
    System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
    const double period = .16;
    double look = 0, measured = 0, ran = 0, duty = 1, bank = .4, limit = 100;
    string done = null;
    List<Proc> run = new List<Proc>(), hold = new List<Proc>();
    while (!ended) {
      string now = line;
      if (now != done || clock.Elapsed.TotalSeconds > look) {
        string[] part = now.Split('|');
        HashSet<int> waited = new HashSet<int>();
        List<int> on = Numbers(part[1], waited);
        Dictionary<int, List<int>> under = Parents();
        limit = double.Parse(part[0], System.Globalization.CultureInfo.InvariantCulture);
        run = Tree(on, under);
        hold = Tree(Numbers(part[2], null), under);
        HashSet<int> used = new HashSet<int>();
        foreach (Proc p in run) used.Add(p.Pid);
        foreach (Proc p in hold) used.Add(p.Pid);
        foreach (Proc p in new List<Proc>(known.Values)) if (!used.Contains(p.Pid)) { Go(p); CloseHandle(p.H); known.Remove(p.Pid); }
        foreach (Proc p in run) Turn(p, limit >= 100 || waited.Count > 0 ? 2 : 0);
        look = clock.Elapsed.TotalSeconds + .25;
        done = now;
      }
      foreach (Proc p in hold) Stop(p);
      foreach (Proc p in run) Go(p);
      if (limit >= 100 || run.Count == 0) { duty = 1; bank = .4; ran = 0; measured = clock.Elapsed.TotalSeconds; Thread.Sleep(100); continue; }
      double t = clock.Elapsed.TotalSeconds, d = t - measured;
      if (d >= .25) {
        // Short bursts pass, the average holds. A little below the limit, because the use of the card is only known afterwards.
        double cap = Math.Max(.03, limit / 100 - .02), use = Use(run), share = Math.Max(.05, Math.Min(1, ran / d));
        bank = Math.Max(-.5, Math.Min(.4, bank + (cap - use) * d));
        duty = bank > 0 ? 1 : Math.Min(1, Math.Max(.1, .8 * cap / Math.Max(.8 * cap, use / share)));
        measured = t;
        ran = 0;
      }
      double from = clock.Elapsed.TotalSeconds;
      Thread.Sleep((int)(1000 * period * duty));
      ran += clock.Elapsed.TotalSeconds - from;
      if (duty < .97) { foreach (Proc p in run) Stop(p); Thread.Sleep((int)(1000 * period * (1 - duty))); }
    }
    foreach (Proc p in known.Values) TerminateProcess(p.H, 1);
  }
}
'@
Add-Type -TypeDefinition $code
[Share]::Run()
