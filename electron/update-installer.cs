// Small Windows-only companion. No shell, elevation, URL handling or process termination.
using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Threading;
using Microsoft.Win32;

internal static class UpdateInstaller {
    static bool Registered(string directory) {
        string cli = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Fengsha\VideoDownloader", "CliPath", null) as string;
        return String.Equals(cli, Path.Combine(directory,"fengsha-cli.cmd"), StringComparison.OrdinalIgnoreCase);
    }
    static bool Running() {
        var processes = Process.GetProcessesByName("FengshaVideoDownloader");
        foreach (var process in processes) process.Dispose();
        return processes.Length != 0;
    }
    static int Main(string[] args) {
        if (args.Length != 6) return 2;
        try {
            string exe = Path.GetFullPath(args[0]), dir = Path.GetDirectoryName(exe);
            string file = Path.GetFullPath(args[1]), folder = Path.GetDirectoryName(file);
            string version = args[2], digest = args[3];
            string flag = Path.Combine(folder,"install-" + Process.GetCurrentProcess().Id);
            string marker = Path.Combine(Path.GetDirectoryName(folder),"last-failure.txt");
            if (!Registered(dir) || Path.GetFileName(exe) != "FengshaVideoDownloader.exe" ||
                Path.GetFileName(file) != "FengshaVideoDownloader-" + version + "-setup.exe") return 3;
            using (var parent = Process.GetProcessById(Int32.Parse(args[5]))) {
                File.WriteAllText(flag + ".waiting", "");
                if (!parent.WaitForExit(120000) || !File.Exists(flag + ".ready")) return 4;
            }
            try {
                for (int i = 0; i < 30 && Running(); i++) Thread.Sleep(300);
                if (!Registered(dir) || Running()) throw new IOException();
                using (var stream = File.Open(file, FileMode.Open, FileAccess.Read, FileShare.Read))
                using (var hash = SHA256.Create()) {
                    if (stream.Length != Int64.Parse(args[4]) ||
                        !String.Equals(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", ""),
                                       digest, StringComparison.OrdinalIgnoreCase)) throw new IOException();
                    if (Running()) throw new IOException();
                    var start = new ProcessStartInfo(file,"/S /D=" + dir) {
                        UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = folder
                    };
                    using (var setup = Process.Start(start)) {
                        setup.WaitForExit();
                        if (setup.ExitCode != 0) throw new IOException();
                    }
                }
                var info = File.ReadAllText(Path.Combine(dir,"resources","cli","version.json")).Trim();
                if (!Registered(dir) || !File.Exists(exe) ||
                    info != "{\"version\":\"" + version + "\"}") throw new IOException();
            } catch {
                File.WriteAllText(marker, version);
                return 5;
            } finally {
                if (File.Exists(exe) && Registered(dir) && !Running())
                    Process.Start(new ProcessStartInfo(exe) { WorkingDirectory=dir, UseShellExecute=false });
            }
            File.Delete(flag + ".ready");
            File.Delete(file);
            Directory.Delete(folder, false);
            return 0;
        } catch { return 6; }
    }
}
