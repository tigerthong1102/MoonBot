package com.openmausbot.companion.pdf;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.*;
import android.graphics.*;
import android.graphics.pdf.PdfDocument;
import android.os.*;
import java.io.*;
import java.nio.ByteBuffer;
import java.util.UUID;
import java.util.concurrent.*;

public class PdfPreviewInstrumentation extends Instrumentation {
    @Override public void onCreate(Bundle arguments) { super.onCreate(arguments); start(); }
    private void require(boolean condition, String detail) {
        if (!condition) throw new AssertionError(detail);
    }
    private class Worker implements ServiceConnection, AutoCloseable {
        final CompletableFuture<IPdfWorker> bound = new CompletableFuture<>();
        final CountDownLatch death = new CountDownLatch(1);
        final BlockingQueue<String> pages = new LinkedBlockingQueue<>();
        final IBinder owner = new Binder();
        IPdfWorker api;
        final IPdfPage.Stub listener = new IPdfPage.Stub() {
            @Override public void failed() { pages.add("failed"); }
            @Override public void ready(int index,int count,int width,int height,ParcelFileDescriptor pixels,String text,boolean clipped) {
                try (InputStream input=new ParcelFileDescriptor.AutoCloseInputStream(pixels)) {
                    byte[] data=new byte[width*height*4];
                    int offset=0;
                    while (offset<data.length) {
                        int n=input.read(data,offset,data.length-offset);
                        if(n<=0) throw new IOException("short pixel stream");
                        offset+=n;
                    }
                    if(input.read()!=-1) throw new IOException("long pixel stream");
                    int hash=ByteBuffer.wrap(data).hashCode();
                    pages.add(index+"/"+count+":"+text+":"+hash);
                } catch (Exception error) { pages.add("pixel error"); }
            }
        };
        Worker() throws Exception {
            Context app=getTargetContext();
            Intent intent=new Intent(app,PdfPreviewService.class);
            boolean ok=Build.VERSION.SDK_INT>=29
                ? app.bindIsolatedService(intent,Context.BIND_AUTO_CREATE,
                    "pdf" + UUID.randomUUID().toString().replace("-",""),app.getMainExecutor(),this)
                : app.bindService(intent,this,Context.BIND_AUTO_CREATE);
            require(ok,"bind");
            api=bound.get(10,TimeUnit.SECONDS);
            api.asBinder().linkToDeath(death::countDown,0);
        }
        public void onServiceConnected(ComponentName name, IBinder service) { bound.complete(IPdfWorker.Stub.asInterface(service)); }
        public void onServiceDisconnected(ComponentName name) { death.countDown(); }
        String next() throws Exception { return pages.poll(9,TimeUnit.SECONDS); }
        public void close() { try { api.cancel(owner); } catch (RemoteException ignored) {} getTargetContext().unbindService(this); }
    }
    @Override public void onStart() {
        Bundle report = new Bundle();
        File pdf=null;
        try {
            pdf=File.createTempFile("synthetic", ".pdf",getTargetContext().getCacheDir());
            PdfDocument doc=new PdfDocument();
            try (FileOutputStream out=new FileOutputStream(pdf)) {
                for (int i=1;i<=3;i++) {
                    PdfDocument.Page page=doc.startPage(new PdfDocument.PageInfo.Builder(i==3 ? 361 : 360,480,i).create());
                    Paint paint=new Paint(); paint.setTextSize(20);
                    if(i==1) page.getCanvas().drawText("Fixture total -42",20,40,paint);
                    else if(i==2) page.getCanvas().drawRect(100,100,300,350,paint);
                    else page.getCanvas().drawText("Tiếng Việt 12.500đ",20,40,paint);
                    doc.finishPage(page);
                }
                doc.writeTo(out);
            } finally { doc.close(); }
            try (Worker w=new Worker(); ParcelFileDescriptor source=ParcelFileDescriptor.open(pdf,ParcelFileDescriptor.MODE_READ_ONLY)) {
                w.api.open(source,w.owner,w.listener);
                String first=w.next();
                require(first!=null && first.startsWith("0/3:Fixture total -42:"),"first page: "+first);
                IBinder stranger=new Binder();
                w.api.page(0,1,0,0,stranger,w.listener);
                require("failed".equals(w.next()),"foreign owner must not read a page");
                w.api.cancel(stranger);
                if (Build.VERSION.SDK_INT < 29) {
                    // Legacy bindService can return the same isolated process to
                    // two callers. A second owner must never read the first PDF.
                    try (Worker other=new Worker()) {
                        other.api.page(0,1,0,0,other.owner,other.listener);
                        require("failed".equals(other.next()),"second binding read another owner's page");
                        other.api.cancel(other.owner);
                    }
                }
                w.api.page(0,4,0,0,w.owner,w.listener);
                String tile=w.next();
                require(tile!=null && !tile.equals(first) && tile.startsWith("0/3:Fixture total -42:"),"native zoom");
                w.api.page(1,1,0,0,w.owner,w.listener);
                String image=w.next();
                require(image!=null && image.startsWith("1/3::"),"image-only page: "+image);
                w.api.page(2,1,0,0,w.owner,w.listener);
                String vietnamese=w.next();
                require(vietnamese!=null && vietnamese.startsWith("2/3:Tiếng Việt 12.500đ:"),"Vietnamese text: "+vietnamese);
                w.api.cancel(w.owner);
                require(w.death.await(3,TimeUnit.SECONDS),"worker cancellation");
            }
            try (Worker w=new Worker()) {
                ParcelFileDescriptor[] pipe=ParcelFileDescriptor.createPipe();
                try {
                    w.api.open(pipe[0],w.owner,w.listener);
                    require(w.death.await(8,TimeUnit.SECONDS),"blocked pipe watchdog");
                } finally { pipe[0].close();pipe[1].close(); }
            }
            File oversize=File.createTempFile("oversize", ".pdf",getTargetContext().getCacheDir());
            try {
                try (RandomAccessFile file=new RandomAccessFile(oversize,"rw")) { file.setLength(4L*1024*1024+1); }
                try (Worker w=new Worker(); ParcelFileDescriptor source=ParcelFileDescriptor.open(oversize,ParcelFileDescriptor.MODE_READ_ONLY)) {
                    w.api.open(source,w.owner,w.listener);
                    require(w.death.await(8,TimeUnit.SECONDS),"oversized PDF was not rejected");
                }
            } finally { oversize.delete(); }
            report.putString("result","Synthetic PDF: text, raster, 4x detail, page selection, owner isolation, cancellation, oversized input and stalled-input timeout passed");
            finish(Activity.RESULT_OK,report);
        } catch (Throwable failure) {
            report.putString("error",failure.toString());
            finish(Activity.RESULT_CANCELED,report);
        } finally { if (pdf!=null) pdf.delete(); }
    }
}
