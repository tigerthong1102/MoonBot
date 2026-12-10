// The trusted desktop owns the cookie and the local proof. The hosted page only sees its question and fixed options.
export function createRoutineQuestionBridge({
  context,
  approve,
  now = Date.now,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  let active;
  const unavailable = () => Error("routine_question_unavailable");
  const token = (s) =>
    typeof s === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
  async function destination(ctx, room, peer) {
    if (!token(room) || !token(peer)) throw unavailable();
    const { rooms } = await ctx.inbox("rooms");
    const group = rooms.find(
      (r) =>
        r.id === room &&
        Boolean(r.routineSeat) &&
        r.kind === "group" &&
        r.state === "active" &&
        !r.muted &&
        !r.announcements,
    );
    if (!group) throw unavailable();
    const { members } = await ctx.inbox("rooms/" + room);
    const person = members.find(
      (m) => m.id === peer && !m.muted && m.id !== ctx.owner,
    );
    if (!person) throw unavailable();
    return {
      title: group.title,
      email: person.email,
      stamp: group.routineSeat,
    };
  }
  async function watch(state) {
    const { ctx, routine, receipt, route } = state;
    let delivered = false;
    try {
      while (active === state && ctx.current() && now() < receipt.expires) {
        await wait(3000);
        if (active !== state || !ctx.current() || now() >= receipt.expires)
          break;
        await ctx.local({ routine, id: state.request });
        let row;
        try {
          row = await ctx.inbox(route, {
            action: "read",
            id: receipt.id,
            owner: ctx.owner,
          });
        } catch (error) {
          if (error?.code === "INBOX_NETWORK_UNAVAILABLE") continue;
          throw error;
        }
        if (
          active !== state ||
          now() >= receipt.expires ||
          !ctx.current() ||
          row.id !== receipt.id ||
          row.owner !== ctx.owner ||
          row.peer !== receipt.peer ||
          row.post !== receipt.post ||
          row.expires !== receipt.expires
        )
          break;
        if (row.picked === null && row.reply === null) continue;
        if (
          !Number.isSafeInteger(row.picked) ||
          row.picked < 0 ||
          row.picked >= state.choices.length ||
          !Number.isSafeInteger(row.reply) ||
          row.reply <= row.post
        )
          break;
        await ctx.local({ routine, id: state.request, picked: row.picked });
        delivered = true;
        return;
      }
    } finally {
      if (active === state) {
        active = undefined;
        if (!delivered && ctx.current())
          await ctx
            .inbox(route, {
              action: "cancel",
              id: receipt.id,
              owner: ctx.owner,
            })
            .catch(() => {});
      }
    }
  }
  return {
    async choices(room) {
      const ctx = await context();
      if (room === undefined) {
        const { rooms } = await ctx.inbox("rooms");
        return {
          owner: ctx.owner,
          rooms: rooms
            .filter(
              (r) =>
                Boolean(r.routineSeat) &&
                r.kind === "group" &&
                r.state === "active" &&
                !r.muted &&
                !r.announcements,
            )
            .map(({ id, title }) => ({ id, title })),
        };
      }
      if (!token(room)) throw unavailable();
      const { members } = await ctx.inbox("rooms/" + room);
      return {
        owner: ctx.owner,
        members: members
          .filter((m) => !m.muted && m.id !== ctx.owner)
          .map(({ id, email }) => ({ id, email })),
      };
    },
    async share(routine, owner, room, peer) {
      if (active || !token(routine)) throw unavailable();
      const state = {};
      active = state;
      try {
        const ctx = await context();
        if (ctx.owner !== owner) throw unavailable();
        const route = "rooms/" + room + "/routine-questions";
        const member = await destination(ctx, room, peer);
        const q = await ctx.local({ routine });
        const expires = now() + 300_000;
        if (!(await approve(ctx, { ...member, ...q, room, peer, expires })))
          return false;
        await ctx.local({ routine, id: q.id });
        const live = await destination(ctx, room, peer);
        if (
          !ctx.current() ||
          active !== state ||
          live.stamp !== member.stamp ||
          live.title !== member.title ||
          live.email !== member.email ||
          now() >= expires
        )
          throw unavailable();
        await ctx.local({ routine, id: q.id });
        const shareId = crypto.randomUUID();
        const offer = {
          action: "open",
          stamp: member.stamp,
          id: shareId,
          owner,
          peer,
          question: q.question,
          choices: q.choices,
          expires,
        };
        let receipt;
        try {
          receipt = await ctx.inbox(route, offer);
        } catch (error) {
          if (
            error?.code !== "INBOX_NETWORK_UNAVAILABLE" ||
            !ctx.current() ||
            active !== state ||
            now() >= expires
          )
            throw error;
          await ctx.local({ routine, id: q.id });
          receipt = await ctx.inbox(route, offer);
        }
        if (
          !ctx.current() ||
          receipt.id !== shareId ||
          receipt.owner !== owner ||
          receipt.peer !== peer ||
          !Number.isSafeInteger(receipt.post) ||
          receipt.post <= 0 ||
          receipt.expires !== expires
        )
          throw unavailable();
        if (active !== state) {
          await ctx.inbox(route, { action: "cancel", id: receipt.id, owner });
          return false;
        }
        Object.assign(state, {
          ctx,
          routine,
          request: q.id,
          receipt,
          route,
          choices: q.choices,
        });
        void watch(state).catch(() => {});
        return true;
      } finally {
        if (active === state && !state.receipt) active = undefined;
      }
    },
    async stop() {
      const s = active;
      active = undefined;
      if (s?.receipt && s.ctx.current())
        await s.ctx.inbox(s.route, {
          action: "cancel",
          id: s.receipt.id,
          owner: s.ctx.owner,
        });
    },
  };
}
