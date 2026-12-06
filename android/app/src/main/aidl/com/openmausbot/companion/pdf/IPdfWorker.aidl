package com.openmausbot.companion.pdf;
import android.os.ParcelFileDescriptor;
import com.openmausbot.companion.pdf.IPdfPage;
oneway interface IPdfWorker {
    void open(in ParcelFileDescriptor source, IBinder owner, IPdfPage listener);
    void page(int index, int zoom, int column, int row, IBinder owner, IPdfPage listener);
    void cancel(IBinder owner);
}
