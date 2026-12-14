export function canRevise(job,role) {
  const limit=job.roles.length+6+Number(!!job.autoTeam && !job.reuse)+(job.room?.length??0);
  if (job.limit<limit) return true;
  return job.limit===limit && role==="marketing" &&
    job.answers.some(a=>a.key==="marketing" && a.warnings?.includes("stale_film"));
}
