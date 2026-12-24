import { Fragment } from "react";
import { figureRuns } from "../../electron/ken-figures.js";

export function KenFigures({ text }: { text: string }) {
  if (!text) return null;
  return figureRuns(text).map((run, i) => typeof run === "string" ? run :
    <bdi key={i} dir="ltr"><bdo dir="ltr">{run.map((part, j) =>
      <Fragment key={j}>{j > 0 && <wbr/>}{part}</Fragment>)}</bdo></bdi>);
}
