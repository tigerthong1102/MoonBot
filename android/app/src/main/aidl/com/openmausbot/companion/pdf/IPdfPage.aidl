package com.openmausbot.companion.pdf;
import android.os.ParcelFileDescriptor;
oneway interface IPdfPage {
    void ready(int index, int count, int width, int height, in ParcelFileDescriptor pixels, String text, boolean clipped);
    void failed();
}
