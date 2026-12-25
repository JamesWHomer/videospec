# Windows: freezes these processes (ids with commas between) and all they started, and says "held". Lets them go on
# when its input ends, which also happens when the app is gone, so nothing is ever left frozen.
$ErrorActionPreference = 'Stop'
$roots = @($args[0] -split ',' | ForEach-Object { [int]$_ })
Add-Type -Namespace Videospec -Name Nt -MemberDefinition @'
[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr process);
[DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr process);
'@
$held = @{}
try {
  do { # parents first, and again until nothing new has started
    $new = 0; $tree = @{}
    foreach ($p in (Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate | Sort-Object CreationDate)) {
      $id = [int]$p.ProcessId; $parent = [int]$p.ParentProcessId
      if (-not (($roots -contains $id) -or ($tree.ContainsKey($parent) -and $tree[$parent] -le $p.CreationDate))) { continue }
      $tree[$id] = $p.CreationDate
      if ($held.ContainsKey($id)) { continue }
      try { $process = [Diagnostics.Process]::GetProcessById($id); $handle = $process.Handle } catch { continue } # just ended
      if ([Videospec.Nt]::NtSuspendProcess($handle) -ne 0) { if ($process.HasExited) { continue }; throw "Windows would not pause process $id." }
      $held[$id] = $process; $new++
    }
  } while ($new)
  [Console]::Out.WriteLine('held')
  while ($null -ne [Console]::In.ReadLine()) { }
} finally { foreach ($process in $held.Values) { [void][Videospec.Nt]::NtResumeProcess($process.Handle) } }
