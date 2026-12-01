import { body, handle } from "@/lib/api";
import { addManualWork, deleteWork, updateWork } from "@/lib/billing";

// PATCH { items: [{ id, title?, date?, hours?, rate?, amount?, note?, status?: "unbilled"|"excluded" }] } · edit billable work.
export async function PATCH(req: Request) {
  const b = await body(req);
  return handle(async () => ({ work: await updateWork(b.items) }), req);
}

// POST { project_id, title, hours, date?, note? } · record time by hand.
export async function POST(req: Request) {
  const b = await body(req);
  return handle(async () => ({ work: await addManualWork(b) }), req);
}

// DELETE { id } · delete time or a cost entered by hand.
export async function DELETE(req: Request) {
  const b = await body(req);
  return handle(async () => await deleteWork(typeof b.id === "string" ? b.id : ""), req);
}
