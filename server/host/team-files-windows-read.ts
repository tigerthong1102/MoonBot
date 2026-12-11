export const windowsReadMethods = String.raw`
    [StructLayout(LayoutKind.Sequential)]
    struct FileInfo {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfo info);
    [DllImport("kernel32.dll")]
    static extern uint GetFileType(SafeFileHandle file);

    static byte[] ReadFile(string path, int limit) {
        if (limit < 0) throw new ArgumentException();
        using (SafeFileHandle file = CreateFileW(path, 0x80000000, 1, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
            if (file.IsInvalid) throw LastError();
            FileInfo info;
            if (!GetFileInformationByHandle(file, out info)) throw LastError();
            if (GetFileType(file) != 1 || (info.Attributes & 0x450) != 0 || info.Links != 1 ||
                (info.IndexHigh == 0 && info.IndexLow == 0) || !String.Equals(path, VolumePath(file), StringComparison.OrdinalIgnoreCase))
                throw new Win32Exception(1920);
            if (info.SizeHigh != 0 || info.SizeLow > limit) throw new Win32Exception(223);
            int size = (int)info.SizeLow;
            byte[] bytes = new byte[size];
            using (var stream = new System.IO.FileStream(file, System.IO.FileAccess.Read)) {
                int used = 0;
                while (used < size) {
                    int count = stream.Read(bytes, used, size - used);
                    if (count == 0) throw new System.IO.EndOfStreamException();
                    used += count;
                }
                if (stream.ReadByte() != -1) throw new Win32Exception(223);
            }
            return bytes;
        }
    }

    static byte[] ReadRelative(string path, string[] parts, int index, int remaining) {
        string name = parts[index];
        if (name.Length == 0 || name == "." || name == ".." || name.IndexOfAny(new char[] { ':', '\\', '/', '\0' }) >= 0)
            throw new ArgumentException();
        string next = path.TrimEnd('\\') + "\\" + name;
        if (index == parts.Length - 1) return ReadFile(next, remaining);
        using (SafeFileHandle child = OpenDirectory(next)) {
            return ReadRelative(VolumePath(child), parts, index + 1, remaining);
        }
    }
    static void ReadBatch() {
        string root = Console.ReadLine();
        int remaining = Int32.Parse(Console.ReadLine(), CultureInfo.InvariantCulture);
        using (var output = new System.IO.BinaryWriter(Console.OpenStandardOutput())) {
            string entry;
            while ((entry = Console.ReadLine()) != null) {
                byte[] bytes;
                try { bytes = ReadRelative(root, entry.Split('/'), 0, remaining); }
                catch (Win32Exception e) {
                    if (e.NativeErrorCode != 2 && e.NativeErrorCode != 3 && e.NativeErrorCode != 1920 && e.NativeErrorCode != 267) throw;
                    output.Write(-1);
                    continue;
                }
                remaining -= bytes.Length;
                output.Write(bytes.Length);
                output.Write(bytes);
            }
        }
    }
`;
