import { PASS, type RouteHandler } from "../routes/pass.ts";

export const retiredGitCredentialRoute: RouteHandler = async ({ path, res }) => {
  if (path !== "/api/github/git-credential") return PASS;
  res.writeHead(410, { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" }).end("Git credential export is unavailable.\n");
};
