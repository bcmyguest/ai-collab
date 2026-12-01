// Starts the messaging server with Next.js, so push notifications go out before any browser connects.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ui } = await import("./server/instance.js");
  const instance = await ui().catch(err => console.error("ai-collab UI failed to start:", err.message));
  // next start exits on SIGTERM only once every connection ends; the open event streams never would.
  if (instance) for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => instance.close());
}
