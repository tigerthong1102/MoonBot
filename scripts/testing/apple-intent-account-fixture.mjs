export function accountFixture(raw, init) {
  const path = new URL(raw).pathname;
  const id = path.endsWith("/sign-in/email-otp")
    ? JSON.parse(init.body).email.split("@")[0]
    : new Headers(init.headers)
        .get("authorization")
        ?.slice("Bearer fixture-account-bearer-only-for-tests-".length);
  const user = { id, email: id + "@example.test", emailVerified: true };
  if (path.endsWith("/sign-in/email-otp"))
    return Response.json(
      { user },
      { headers: { "set-auth-token": "fixture-account-bearer-only-for-tests-" + id } },
    );
  if (path === "/api/auth/get-session") return Response.json({ session: { id: "fixture-session-" + id } });
  if (path === "/v1/me") return Response.json({ user });
  throw Error("unexpected account request");
}
