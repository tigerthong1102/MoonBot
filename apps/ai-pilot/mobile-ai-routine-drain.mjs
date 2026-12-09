export async function drainAiRoutines(routines, stopped, batch = 16) {
  for (let i=0;i<batch;i++) {
    if (stopped() || !await routines.tick()) return false;
  }
  return true;
}
