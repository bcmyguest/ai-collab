import path from "node:path";
import { configDir } from "./config.ts";

export function pgPasswordFile(env: NodeJS.ProcessEnv): string {
  return path.join(configDir(env), "pg-password");
}
