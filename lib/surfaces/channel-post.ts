// Posts to the shared channel; a progress post also records on the session's building task.
import { sendMessage } from "../messaging.ts";
import { storedMode } from "../mode.ts";
import { PROGRESS_MAX, clipProgress, ownedBuilding, recordOwnerProgress } from "../tasks.ts";
import { onHost } from "../run-terminal.ts";
import { busTaskCall } from "../task-route.ts";
import type { SurfaceConfig } from "./types.ts";

export interface ChannelPost {
  body: string;
  reply_to?: string;
  progress?: boolean;
  attachment?: string;
  urgent?: boolean;
  priority?: string;
  expectReply?: boolean;
}

export interface NoteStream {
  write: (text: string) => void;
}

export async function postToChannel(
  cfg: SurfaceConfig,
  { body, reply_to: replyTo, progress, attachment, urgent, priority, expectReply }: ChannelPost,
  env: NodeJS.ProcessEnv,
  stderr: NoteStream = process.stderr,
) {
  const { mode } = storedMode(cfg);
  if (progress === true && mode === "quiet") return { sent: false, reason: "AFK mode is QUIET: progress posts are dropped." };
  // A progress note is status for the operator: an @harness in its prose must not wake that harness's idle sessions.
  const level = progress === true && priority === undefined && urgent !== true ? "fyi" : priority;
  // Validation (priority, expect-reply) runs in sendMessage, so a bad flag fails before anything is posted.
  await sendMessage(cfg, "all", body, { replyTo, attachment, urgent, priority: level, expectReply, ...(progress === true ? { progress: true } : {}) });
  if (progress !== true) return { sent: true, mode };
  // The post already went out, so a task store fault becomes a note and never a failed (retried) send.
  const notes: string[] = [];
  let owned = 0;
  try {
    // A sandbox's own store path is empty; the bus records on the host store (docs/tasks.md#sandboxed-sessions).
    if (!onHost(env)) owned = (await busTaskCall(cfg, "progress", { text: body, session: cfg.session })).owned;
    else {
      owned = ownedBuilding(cfg, env).length;
      try {
        await recordOwnerProgress(cfg, body, env);
      } catch (error) {
        stderr.write(`ai-collab: task progress not recorded: ${(error as Error).message}\n`);
      }
    }
  } catch (error) {
    stderr.write(`ai-collab: task store unavailable: ${(error as Error).message}\n`);
    notes.push(`task store unavailable: ${(error as Error).message}`);
  }
  if (clipProgress(body).truncated) notes.push(`progress clipped to ${PROGRESS_MAX} characters on its task entries`);
  if (!owned && !notes.some((n) => n.startsWith("task store"))) notes.push("no building task is owned by this session; the note went to the channel only");
  return notes.length ? { sent: true, mode, notes } : { sent: true, mode };
}
