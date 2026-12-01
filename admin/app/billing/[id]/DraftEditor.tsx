"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { hoursLabel, itemAmount, money, type BillingDoc, type WorkItem } from "@/lib/billingTypes";
import { api, btnGhost, btnPrimary, inputBase } from "@/components/ProjectBits";
import { useToast } from "@/components/Toast";
import WorkEditor from "../WorkEditor";

const day = (iso: string) => iso.slice(0, 10);

/** Everything about a draft can change: dates, notes, which work is on it, and each line's details. */
export default function DraftEditor({ doc, lineItems, unbilled }: { doc: BillingDoc; lineItems: WorkItem[]; unbilled: WorkItem[] }) {
  const router = useRouter();
  const { toast } = useToast();
  const isInvoice = doc.kind === "invoice";
  const [form, setForm] = useState({ issued_on: doc.issued_on, due_on: doc.due_on || "", notes: doc.notes });
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const patch = async (data: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      await api(`/api/billing/documents/${doc.id}`, "PATCH", data);
      toast(done);
      router.refresh();
      return true;
    } catch (err) {
      toast({ message: (err as Error).message, tone: "error" });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const saveDetails = () =>
    patch({ issued_on: form.issued_on, notes: form.notes, ...(isInvoice ? { due_on: form.due_on } : {}) }, "Saved.");
  const addSelected = async () => {
    if (await patch({ add_work_ids: [...adding] }, `${adding.size} added.`)) setAdding(new Set());
  };
  const toggle = (id: string) => setAdding((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <section className="print:hidden mb-8 max-w-3xl border border-line p-4 space-y-5">
      <div>
        <p className="mono-label mb-2">Edit this draft</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-xs text-fg-dim">Issued<input value={form.issued_on} onChange={(e) => setForm({ ...form, issued_on: e.target.value })} type="date" className={`${inputBase} w-full mt-1`} /></label>
          {isInvoice ? (
            <label className="text-xs text-fg-dim">Due<input value={form.due_on} onChange={(e) => setForm({ ...form, due_on: e.target.value })} type="date" className={`${inputBase} w-full mt-1`} /></label>
          ) : null}
          <label className="text-xs text-fg-dim sm:col-span-2">Notes printed under the lines
            <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} className={`${inputBase} w-full mt-1`} />
          </label>
          <div><button onClick={saveDetails} disabled={busy} className={btnPrimary}>Save</button></div>
        </div>
      </div>

      <div>
        <p className="mono-label mb-2">Lines</p>
        <ul className="divide-y divide-line border-y border-line">
          {lineItems.map((w) => (
            <li key={w.id} className="py-2 text-sm">
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-mono text-xs w-24">{day(w.merged_at)}</span>
                <span className="flex-1 min-w-[10rem]">{w.title}</span>
                <span className="font-mono text-xs">{w.kind === "expense" ? "cost" : hoursLabel(w.hours)}</span>
                <span className="font-mono text-xs w-20 text-right">{money(itemAmount(w))}</span>
                <button onClick={() => setEditing(editing === w.id ? null : w.id)} className={btnGhost}>{editing === w.id ? "Close" : "Edit"}</button>
                <button onClick={() => patch({ remove_work_ids: [w.id] }, "Removed. It is unbilled again.")} disabled={busy || lineItems.length < 2} title={lineItems.length < 2 ? "A draft needs one line; delete the draft instead" : undefined} className={btnGhost}>Remove</button>
              </div>
              {editing === w.id ? <WorkEditor item={w} onDone={(changed) => { setEditing(null); if (changed) router.refresh(); }} /> : null}
            </li>
          ))}
        </ul>
      </div>

      <div>
        <p className="mono-label mb-2">Add unbilled work</p>
        {unbilled.length ? (
          <>
            <ul className="space-y-1 mb-2">
              {unbilled.map((w) => (
                <li key={w.id}>
                  <label className="flex flex-wrap items-center gap-3 text-sm">
                    <input type="checkbox" checked={adding.has(w.id)} onChange={() => toggle(w.id)} />
                    <span className="font-mono text-xs w-24">{day(w.merged_at)}</span>
                    <span className="flex-1 min-w-[10rem]">{w.title}</span>
                    <span className="font-mono text-xs">{money(itemAmount(w))}</span>
                  </label>
                </li>
              ))}
            </ul>
            <button onClick={addSelected} disabled={busy || !adding.size} className={btnGhost}>Add selected</button>
          </>
        ) : (
          <p className="text-xs text-fg-dim">No other unbilled work for this client. Add time or a cost on the Billing page, then add it here.</p>
        )}
      </div>
    </section>
  );
}
