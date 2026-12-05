import { ui } from "../../../server/instance.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(request) {
  return (await ui()).startQueue(request);
}
