// Device time is advisory for conversation only. Scheduling and billing use their own clocks.
export function phoneClock(headers) {
  const seconds = headers["x-startupbot-phone-time"];
  const zone = headers["x-startupbot-time-zone"];
  if (typeof seconds !== "string" || !/^[0-9]{10}$/.test(seconds) ||
      typeof zone !== "string" || zone.length > 80 || !/^[A-Za-z0-9_+/:-]+$/.test(zone)) return null;
  try {
    // Foundation also represents fixed offsets as GMT+0530.
    const timeZone = zone.replace(/^GMT([+-])([0-9]{2}):?([0-9]{2})$/, "$1$2:$3");
    const local = new Intl.DateTimeFormat("sv-SE", {
      timeZone, dateStyle: "short", timeStyle: "medium", hourCycle: "h23",
    }).format(Number(seconds) * 1000);
    return `Phone local time at send: ${local} (${zone}). Interpret today and deadlines in this zone. If a deadline has passed, flag it and suggest an action that is still possible.`;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export function withPhoneClock(request, clock) {
  if (!clock) return request;
  const [system, ...rest] = request.messages;
  return {...request, messages: [{...system, content: system.content + " " + clock}, ...rest]};
}
