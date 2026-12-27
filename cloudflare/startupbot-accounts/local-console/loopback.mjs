import { createServer } from "node:http";
import { once } from "node:events";

// Bind before constructing the launch URL. No fallback address, proxy trust,
// dev tools, file serving, cookies or CORS. Reject duplicate Host headers.
export async function listen(create) {
  let handler,host;
  const server=createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:5000},async(input,output)=>{
    const fail=status=>{
      output.writeHead(status,{"Cache-Control":"no-store",Connection:"close"}).end();
    };
    if (!handler || input.socket.remoteAddress!=="127.0.0.1" || input.headers.host!==host ||
        input.headersDistinct.host?.length!==1 || !/^\/[a-z0-9/-]+$/.test(input.url) || input.url.startsWith("//") ||
        !["GET","POST"].includes(input.method)) return fail(404);
    try {
      const chunks=[];
      let bytes=0;
      for await (const chunk of input) {
        bytes+=chunk.length;
        if (bytes>2048) return fail(413);
        chunks.push(chunk);
      }
      if (bytes && input.method!=="POST") return fail(400);
      const req=new Request("http://"+host+input.url,{method:input.method,headers:input.headers,
        body:bytes ? Buffer.concat(chunks) : undefined});
      const response=await handler.dispatch(req);
      const body=Buffer.from(await response.arrayBuffer());
      output.writeHead(response.status,{...Object.fromEntries(response.headers),
        "Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin",
        "Cross-Origin-Opener-Policy":"same-origin","X-Frame-Options":"DENY","Referrer-Policy":"no-referrer"});
      output.end(body);
    } catch { fail(503); }
  });
  server.maxConnections=16;
  server.setTimeout(15000,socket=>socket.destroy());
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  host="127.0.0.1:"+server.address().port;
  const origin="http://"+host;
  try { handler=create(origin); }
  catch (error) { server.close(); throw error; }
  let stopped=false;
  async function stop() {
    if (stopped) return;
    stopped=true;
    clearInterval(timer);
    server.close();
    server.closeAllConnections();
    await handler.close();
  }
  const timer=setInterval(()=>{ if (handler.expired()) void stop(); },1000);
  return {origin,launch:handler.launch,stop};
}
