// The scan reads sizes from directory enumeration records without opening file names supplied by the team.
export const windowsQuotaMethods = String.raw`
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct FindData {
        public uint Attributes, CreatedLow, CreatedHigh, AccessedLow, AccessedHigh, WrittenLow, WrittenHigh;
        public uint SizeHigh, SizeLow, Reserved0, Reserved1;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string ShortName;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindFirstFileW(string pattern, out FindData data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool FindNextFileW(IntPtr search, out FindData data);
    [DllImport("kernel32.dll")]
    static extern bool FindClose(IntPtr search);

    sealed class Frame : IDisposable {
        public readonly string Path;
        readonly SafeFileHandle pin;
        IntPtr search = new IntPtr(-1);

        public Frame(string path, SafeFileHandle pin) {
            Path = path.TrimEnd('\\');
            this.pin = pin;
        }
        public bool Next(out FindData data) {
            if (search == new IntPtr(-1)) {
                search = FindFirstFileW(Path + @"\*", out data);
                if (search != new IntPtr(-1)) return true;
                int firstError = Marshal.GetLastWin32Error();
                if (firstError == 2) return false; // FILE_NOT_FOUND for an empty search.
                throw new Win32Exception(firstError);
            }
            if (FindNextFileW(search, out data)) return true;
            int error = Marshal.GetLastWin32Error();
            if (error == 18) return false; // NO_MORE_FILES
            throw new Win32Exception(error);
        }
        public void Dispose() {
            if (search != new IntPtr(-1)) FindClose(search);
            if (pin != null) pin.Dispose();
        }
    }

    // The caller holds the root. Each outstanding frame owns the pin to its child until that subtree finishes.
    static long Usage(string root) {
        long bytes = 0;
        Stack<Frame> frames = new Stack<Frame>();
        frames.Push(new Frame(root, null));
        try {
            while (frames.Count != 0) {
                Frame parent = frames.Peek();
                FindData entry;
                if (!parent.Next(out entry)) {
                    frames.Pop().Dispose();
                    continue;
                }
                if (entry.Name == "." || entry.Name == ".." || (entry.Attributes & 0x400) != 0) continue;
                if ((entry.Attributes & 0x10) == 0) {
                    bytes = checked(bytes + ((long)entry.SizeHigh << 32) + entry.SizeLow);
                    continue;
                }
                string next = parent.Path + "\\" + entry.Name;
                SafeFileHandle child = OpenDirectory(next);
                frames.Push(new Frame(next, child));
            }
        } finally {
            while (frames.Count != 0) frames.Pop().Dispose();
        }
        return bytes;
    }
`;
