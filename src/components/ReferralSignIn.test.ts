import { afterEach, expect, it, vi } from "vitest";
import { referralSignIn } from "./ReferralSignIn";

const personal = "/referrals?lang=vi";
const overview = "/admin/ref?lang=vi";
const session = () => new Response(null, { headers: { "x-startupbot-referrals": "authenticated" } });

afterEach(() => vi.unstubAllGlobals());

function visit(staffLink: boolean, callback = false) {
  const replace = vi.fn();
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("location", {
    search: "?lang=vi" + (staffLink ? "&view=overview" : ""),
    hash: callback ? "#continue=" + "A".repeat(48) : "",
    replace,
  });
  vi.stubGlobal("history", { replaceState: vi.fn() });
  return { replace, request };
}

it("keeps a signed-in owner on the personal dashboard when opening a personal link", async () => {
  const { replace, request } = visit(false);
  request.mockResolvedValueOnce(session());
  expect(await referralSignIn()).toBeNull();
  expect(request).toHaveBeenCalledExactlyOnceWith(personal, expect.objectContaining({ method: "HEAD" }));
  expect(replace).toHaveBeenCalledExactlyOnceWith(personal);
});

it.each([200, 404, 503])("checks staff access before following an overview link (%i)", async status => {
  const { replace, request } = visit(true);
  request.mockResolvedValueOnce(session()).mockResolvedValueOnce(new Response(null, { status }));
  expect(await referralSignIn()).toBeNull();
  expect(request).toHaveBeenNthCalledWith(2, overview, expect.objectContaining({ method: "HEAD" }));
  expect(replace).toHaveBeenCalledExactlyOnceWith(status === 200 ? overview : personal);
});

it("returns a member to their report after an account handoff from an overview link", async () => {
  const { replace, request } = visit(true, true);
  const removeItem = vi.fn();
  vi.stubGlobal("sessionStorage", { getItem: () => "b".repeat(64), removeItem });
  request.mockResolvedValueOnce(new Response(null))
    .mockResolvedValueOnce(new Response(null))
    .mockResolvedValueOnce(session())
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect(await referralSignIn()).toBeNull();
  expect(request).toHaveBeenNthCalledWith(2, personal, expect.objectContaining({ method: "POST" }));
  expect(request).toHaveBeenNthCalledWith(4, overview, expect.objectContaining({ method: "HEAD" }));
  expect(removeItem).toHaveBeenCalledOnce();
  expect(replace).toHaveBeenCalledExactlyOnceWith(personal);
});
