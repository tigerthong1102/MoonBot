// The host owns routing, approvals and accounting. Only completed work from this decision belongs here.
const instructions = {
  answer: "Give your independent answer, reasons and uncertainties.",
  critique: "Critique the arguments. Identify the strongest objection and what evidence would change the conclusion.",
  summary: "Distinguish consensus, disagreement and remaining uncertainties. Resolve conflicts from evidence, not votes. Do not invent votes or agreement.",
};

export function councilRound(phase, records) {
  if (!Object.hasOwn(instructions, phase)) throw new Error("Unknown council phase");
  return { instruction: instructions[phase], records: phase === "answer" ? [] : records };
}
