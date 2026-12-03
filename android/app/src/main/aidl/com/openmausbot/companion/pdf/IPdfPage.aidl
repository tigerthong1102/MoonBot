package com.openmausbot.companion.pdf;
import android.os.SharedMemory;
oneway interface IPdfPage {
    void ready(int index, int count, int width, int height, in SharedMemory pixels, String text, boolean clipped);
    void failed();
}
