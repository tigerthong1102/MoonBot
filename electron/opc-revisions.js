export function canRevise(job,role) {
  if (job.heldFilm && role==="film") return false;
  const limit=job.roles.length+6-Number(!!job.heldFilm)+Number(!!job.autoTeam && !job.reuse)+(job.room?.filter(turn=>!turn.reused).length??0);
  if (job.limit<limit) return true;
  const repairs=job.roles.filter(key=>key==="marketing" || (key==="operations" && job.trialContext));
  return job.limit<=limit+2*(repairs.length-1) && repairs.includes(role) &&
    job.answers.some(a=>a.key===role && a.warnings?.includes("stale_film"));
}
