export function canRevise(job,role) {
  if (job.heldFilm && role==="film") return false;
  const limit=job.roles.length+6-Number(!!job.heldFilm)+Number(!!job.autoTeam && !job.reuse)+(job.room?.filter(turn=>!turn.reused).length??0);
  if (job.limit<limit) return true;
  return job.limit===limit && role==="marketing" &&
    job.answers.some(a=>a.key==="marketing" && a.warnings?.includes("stale_film"));
}
