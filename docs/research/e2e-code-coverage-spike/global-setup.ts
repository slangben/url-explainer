import { CoverageReport } from "monocart-coverage-reports";
import options from "./mcr.config.mjs";
export default async () => {
  new CoverageReport(options).cleanCache();
};
