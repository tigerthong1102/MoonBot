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
        IPdfWorker api;
        final IPdfPage.Stub listener = new IPdfPage.Stub() {
            @Override public void failed() { pages.add("failed"); }
            @Override public void ready(int index,int count,int width,int height,SharedMemory pixels,String text,boolean clipped) {
                try (SharedMemory region=pixels) {
                    ByteBuffer buffer = region.mapReadOnly();
                    try {
                        int hash=buffer.hashCode();
                        pages.add(index+"/"+count+":"+text+":"+hash);
                    } finally { SharedMemory.unmap(buffer); }
                } catch (Exception error) { pages.add("pixel error"); }
            }
        };
        Worker() throws Exception {
            Context app=getTargetContext();
            require(app.bindIsolatedService(new Intent(app,PdfPreviewService.class),Context.BIND_AUTO_CREATE,
                "pdf" + UUID.randomUUID().toString().replace("-",""),app.getMainExecutor(),this),"bind");
            api=bound.get(10,TimeUnit.SECONDS);
            api.asBinder().linkToDeath(death::countDown,0);
        }
        public void onServiceConnected(ComponentName name, IBinder service) { bound.complete(IPdfWorker.Stub.asInterface(service)); }
        public void onServiceDisconnected(ComponentName name) { death.countDown(); }
        String next() throws Exception { return pages.poll(9,TimeUnit.SECONDS); }
        public void close() { try { api.cancel(); } catch (RemoteException ignored) {} getTargetContext().unbindService(this); }
    }
    @Override public void onStart() {
        Bundle report = new Bundle();
        File pdf=null;
        try {
            pdf=File.createTempFile("synthetic", ".pdf",getTargetContext().getCacheDir());
            PdfDocument doc=new PdfDocument();
            try (FileOutputStream out=new FileOutputStream(pdf)) {
                for (int i=1;i<=2;i++) {
                    PdfDocument.Page page=doc.startPage(new PdfDocument.PageInfo.Builder(360,480,i).create());
                    Paint paint=new Paint(); paint.setTextSize(20);
                    if(i==1) page.getCanvas().drawText("Fixture total -42",20,40,paint);
                    else page.getCanvas().drawRect(100,100,300,350,paint);
                    doc.finishPage(page);
                }
                doc.writeTo(out);
            } finally { doc.close(); }
            try (Worker w=new Worker(); ParcelFileDescriptor source=ParcelFileDescriptor.open(pdf,ParcelFileDescriptor.MODE_READ_ONLY)) {
                w.api.open(source,w.listener);
                String first=w.next();
                require(first!=null && first.startsWith("0/2:Fixture total -42:"),"first page: "+first);
                w.api.page(0,4,0,0,w.listener);
                String tile=w.next();
                require(tile!=null && !tile.equals(first) && tile.startsWith("0/2:Fixture total -42:"),"native zoom");
                w.api.page(1,1,0,0,w.listener);
                String image=w.next();
                require(image!=null && image.startsWith("1/2::"),"image-only page: "+image);
                w.api.cancel();
                require(w.death.await(3,TimeUnit.SECONDS),"worker cancellation");
            }
            try (Worker w=new Worker()) {
                ParcelFileDescriptor[] pipe=ParcelFileDescriptor.createPipe();
                try {
                    w.api.open(pipe[0],w.listener);
                    require(w.death.await(8,TimeUnit.SECONDS),"blocked pipe watchdog");
                } finally { pipe[0].close();pipe[1].close(); }
            }
            report.putString("result","Synthetic PDF: text, raster, 4x detail, page selection, isolated cancellation and stalled-input timeout passed");
            finish(Activity.RESULT_OK,report);
        } catch (Throwable failure) {
            report.putString("error",failure.toString());
            finish(Activity.RESULT_CANCELED,report);
        } finally { if (pdf!=null) pdf.delete(); }
    }
}
