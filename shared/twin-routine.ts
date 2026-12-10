export const TWIN_ROUTINES_PATH = "/api/ai-twin/routines";

export const TWIN_ROUTINE_QUESTION = TWIN_ROUTINES_PATH + "/question";

export interface TwinRoutineAssignment {
  id: string;
  twin: string;
  revision: number;
  mode: "automatic" | "each-step";
  job: string;
  definition: string;
  proof: string;
}

export interface TwinRoutineChoice {
  id: string;
  name: string;
  prompt: string;
  executor: string;
  automatic: boolean;
  updatedAt: number;
  assignment?: TwinRoutineAssignment;
}

export interface TwinRoutineChoices {
  routines: TwinRoutineChoice[];
}
