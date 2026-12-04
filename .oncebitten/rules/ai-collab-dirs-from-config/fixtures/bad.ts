import path from "node:path";
import { homedir } from "node:os";

export function pgPasswordFile(env: NodeJS.ProcessEnv): string {
  const configHome = env.XDG_CONFIG_HOME || path.join(env.HOME || homedir(), ".config");
  return path.join(configHome, "ai-collab", "pg-password");
}
