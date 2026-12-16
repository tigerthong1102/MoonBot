export function councilRound<T>(phase: "answer" | "critique" | "summary", records: T[]): {
  instruction: string;
  records: T[];
};
