const publicAppRoot = "https://app.startupbot.ai/";

export function searchFile(request, path) {
  const xml = path === "/sitemap.xml";
  if (!xml && path !== "/robots.txt") return null;
  const body = xml
    ? `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${publicAppRoot}</loc></url></urlset>\n`
    : `User-agent: *\nDisallow: /api/\n\nSitemap: ${publicAppRoot}sitemap.xml\n#DaumWebMasterTool:a5ef93e54c077000c747d15227db692aaa4c53834fdfbb28b3153ddbf39c1bfb:dh67FadfobRs5bb1vxGG+A==\n`;
  return new Response(request.method === "HEAD" ? null : body, {headers: {
    "content-type": (xml ? "application/xml" : "text/plain") + "; charset=utf-8",
    "x-content-type-options": "nosniff"
  }});
}

export function isHtmlResponse(response) {
  return response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() === "text/html";
}

// Check the original URL, before any alias is rewritten to the app shell.
export function searchPolicy(request, response) {
  if (response.status === 101) return response;
  const html = isHtmlResponse(response);
  const page = request.url === publicAppRoot && ["GET", "HEAD"].includes(request.method)
    && !request.headers.has("cookie") && !request.headers.has("authorization")
    && response.status === 200 && !response.headers.has("set-cookie")
    && html;
  const out = new Response(response.body, response);
  // Enforce the same response policy for edge routes and workspace responses.
  const path = new URL(request.url).pathname;
  if (path.startsWith("/api/") || path.startsWith("/.well-known/") ||
      request.headers.has("authorization") || request.headers.has("cookie") ||
      out.headers.has("set-cookie") || html) {
    out.headers.set("cache-control", html ? "private, no-store, no-transform" : "private, no-store");
  }
  out.headers.set("strict-transport-security", "max-age=31536000");
  out.headers.set("permissions-policy", "geolocation=(), payment=(), usb=()");
  out.headers.set("x-content-type-options", "nosniff");
  out.headers.set("referrer-policy", "no-referrer");
  out.headers.set("x-robots-tag", page ? "index, follow" : "noindex, nofollow");
  if (!page) return out;
  for (const key of ["etag", "content-length", "last-modified"]) out.headers.delete(key);
  if (request.method === "HEAD") return out;
  return new HTMLRewriter().on("head", {element(el) {
    el.append(`<meta name="startupbot-guest" content="1"><link rel="canonical" href="${publicAppRoot}"><meta name="description" content="Build your AI team with StartupBot. Sign in to the web app to chat with AI agents and manage your workspace in your browser.">`, {html:true});
  }}).transform(out);
}
