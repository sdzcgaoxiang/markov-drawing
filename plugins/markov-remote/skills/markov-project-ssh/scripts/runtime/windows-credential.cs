// The OpenSSH askpass protocol expects a native executable and UTF-8 on stdout.
using System;
using System.IO;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

internal static class CredentialHelper {
    private static int AskOneShot(string portText, string token) {
        int port;
        if (!Int32.TryParse(portText, out port) || port < 1 || port > 65535) return 2;
        using (var client = new TcpClient()) {
            client.SendTimeout = 5000;
            client.ReceiveTimeout = 5000;
            client.Connect("127.0.0.1", port);
            using (NetworkStream stream = client.GetStream()) {
                byte[] req = Encoding.UTF8.GetBytes(token + "\n");
                stream.Write(req, 0, req.Length);
                stream.Flush();
                using (var response = new MemoryStream()) {
                    stream.CopyTo(response);
                    byte[] plain = response.ToArray();
                    if (plain.Length == 0) return 1;
                    try {
                        Stream output = Console.OpenStandardOutput();
                        output.Write(plain, 0, plain.Length);
                        output.WriteByte(10);
                        output.Flush();
                    } finally { Array.Clear(plain, 0, plain.Length); }
                }
            }
        }
        return 0;
    }

    private static int Main(string[] args) {
        bool ask = args.Length == 1;
        if (ask && !args[0].TrimEnd().EndsWith("password:", StringComparison.OrdinalIgnoreCase)) return 2;
        if (ask) {
            string oneShotPort = Environment.GetEnvironmentVariable("MARKOV_SSH_ASKPASS_PORT");
            string oneShotToken = Environment.GetEnvironmentVariable("MARKOV_SSH_ASKPASS_TOKEN");
            if (!String.IsNullOrEmpty(oneShotPort) && !String.IsNullOrEmpty(oneShotToken)) {
                try { return AskOneShot(oneShotPort, oneShotToken); }
                catch (Exception) { return 1; }
            }
        }
        string account = ask ? Environment.GetEnvironmentVariable("MARKOV_SSH_KEYCHAIN_ACCOUNT")
                             : args.Length == 2 ? args[1] : null;
        if (String.IsNullOrEmpty(account)) return 2;
        try {
            string digest;
            using (var hash = SHA256.Create())
                digest = BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(account))).Replace("-", "");
            string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                         "Markov-Remote", "Credentials");
            string path = Path.Combine(folder, digest);
            if (!ask && args[0] == "store") {
                byte[] plain;
                using (var input = new MemoryStream()) {
                    Console.OpenStandardInput().CopyTo(input);
                    plain = input.ToArray();
                }
                try {
                    if (plain.Length == 0 || plain.Length > 16384) return 2;
                    byte[] cipher = ProtectedData.Protect(plain, null, DataProtectionScope.CurrentUser);
                    Directory.CreateDirectory(folder);
                    string tmp = Path.Combine(folder, Path.GetRandomFileName());
                    try {
                        File.WriteAllBytes(tmp, cipher);
                        if (File.Exists(path)) File.Replace(tmp, path, null);
                        else File.Move(tmp, path);
                    } finally { File.Delete(tmp); }
                } finally { Array.Clear(plain, 0, plain.Length); }
                return 0;
            }
            if (!ask && args[0] == "delete") { File.Delete(path); return 0; }
            if (!ask && args[0] != "exists") return 2;
            if (!File.Exists(path)) return 3;
            if (ask) {
                byte[] plain = ProtectedData.Unprotect(File.ReadAllBytes(path), null, DataProtectionScope.CurrentUser);
                try {
                    Stream output = Console.OpenStandardOutput();
                    output.Write(plain, 0, plain.Length);
                    output.WriteByte(10);
                    output.Flush();
                } finally { Array.Clear(plain, 0, plain.Length); }
            }
            return 0;
        } catch (Exception) { return 1; }
    }
}
