import { spawn } from 'node:child_process';
import { join } from 'node:path';

// Scoped setup commands own their descendants, including detached Start-Process children.
export const windowsProcessJob = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class SummonSetupJob {
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
    public long ProcessTime, JobTime;
    public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveProcesses;
    public UIntPtr Affinity;
    public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters {
    public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
  }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
    public BasicLimits Basic;
    public IoCounters Io;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits info, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static IntPtr ownedJob;
  public static void Attach() {
    ownedJob = CreateJobObject(IntPtr.Zero, null);
    if (ownedJob == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
    var limits = new ExtendedLimits();
    limits.Basic.Flags = 0x2000;
    if (!SetInformationJobObject(ownedJob, 9, ref limits, (uint)Marshal.SizeOf(limits)) || !AssignProcessToJobObject(ownedJob, GetCurrentProcess())) {
      int error = Marshal.GetLastWin32Error();
      CloseHandle(ownedJob);
      throw new Win32Exception(error);
    }
  }
}
'@
[SummonSetupJob]::Attach()
`;

export function cleanEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^SUMMON_/i.test(key) &&
    !/(?:SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|CREDENTIAL|AUTHORIZATION|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|AUTH[_-]?TOKEN)/i.test(key)));
}

export function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code !== 'ESRCH'; }
}

export async function terminatePidTree(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (process.platform === 'win32') {
    return new Promise(resolveDone => {
      const killer = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.once('error', () => {
        try { process.kill(pid, 'SIGKILL'); resolveDone(true); } catch { resolveDone(false); }
      });
      killer.once('close', code => resolveDone(code === 0 || !isProcessAlive(pid)));
    });
  }
  try { process.kill(-pid, 'SIGKILL'); return true; }
  catch {
    try { process.kill(pid, 'SIGKILL'); return true; } catch { return !isProcessAlive(pid); }
  }
}

export async function terminateTree(child) {
  if (!child?.pid) return false;
  return terminatePidTree(child.pid);
}
