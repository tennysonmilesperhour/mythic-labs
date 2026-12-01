import { body, handle } from "@/lib/api";
import { deleteDocument, updateDocument } from "@/lib/billing";

// PATCH { status?, notes?, issued_on?, due_on?, add_work_ids?, remove_work_ids? } · dates and lines change only on a draft.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = await body(req);
  return handle(async () => ({ document: await updateDocument(id, b) }), req);
}

// DELETE · delete a draft; its invoice work goes back to unbilled.
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(async () => await deleteDocument(id), req);
}
