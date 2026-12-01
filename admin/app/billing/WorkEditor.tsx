"use client";

import { useState } from "react";
import type { WorkItem } from "@/lib/billingTypes";
import { api, btnGhost, btnPrimary, inputBase } from "@/components/ProjectBits";
import { useToast } from "@/components/Toast";

/** Edit one piece of billable work in place: description, date, hours or cost, rate and note. */
export default function WorkEditor({ item, onDone }: { item: WorkItem; onDone: (changed: boolean) => void }) {
  const { toast } = useToast();
  const cost = item.kind === "expense";
  const [form, setForm] = useState({
    title: item.title,
    date: item.merged_at.slice(0, 10),
    hours: String(item.hours),
    rate: String(item.rate),
    amount: String(item.amount ?? ""),
    note: item.note,
  });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const save = async () => {
    setBusy(true);
    try {
      await api("/api/billing/work", "PATCH", {
        items: [{
          id: item.id,
          title: form.title,
          date: form.date,
          note: form.note,
          ...(cost ? { amount: Number(form.amount) } : { hours: Number(form.hours), rate: Number(form.rate) }),
        }],
      });
      toast("Saved.");
      onDone(true);
    } catch (err) {
      toast({ message: (err as Error).message, tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!confirm(`Delete "${item.title}"?`)) return;
    setBusy(true);
    try {
      await api("/api/billing/work", "DELETE", { id: item.id });
      toast("Deleted.");
      onDone(true);
    } catch (err) {
      toast({ message: (err as Error).message, tone: "error" });
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-2 sm:grid-cols-4 border border-line bg-bg-warm/40 p-3 my-1">
      <label className="text-xs text-fg-dim sm:col-span-4">Description (printed on the invoice)
        <input value={form.title} onChange={set("title")} className={`${inputBase} w-full mt-1`} />
      </label>
      <label className="text-xs text-fg-dim">Date<input value={form.date} onChange={set("date")} type="date" className={`${inputBase} w-full mt-1`} /></label>
      {cost ? (
        <label className="text-xs text-fg-dim">Amount ($)<input value={form.amount} onChange={set("amount")} inputMode="decimal" className={`${inputBase} w-full mt-1`} /></label>
      ) : (
        <>
          <label className="text-xs text-fg-dim">Hours<input value={form.hours} onChange={set("hours")} inputMode="decimal" className={`${inputBase} w-full mt-1`} /></label>
          <label className="text-xs text-fg-dim">Rate per hour ($)<input value={form.rate} onChange={set("rate")} inputMode="decimal" className={`${inputBase} w-full mt-1`} /></label>
        </>
      )}
      <label className={`text-xs text-fg-dim ${cost ? "sm:col-span-2" : ""}`}>Private note (not printed)<input value={form.note} onChange={set("note")} className={`${inputBase} w-full mt-1`} /></label>
      <div className="flex flex-wrap gap-2 sm:col-span-4">
        <button onClick={save} disabled={busy || !form.title.trim()} className={btnPrimary}>Save</button>
        <button onClick={() => onDone(false)} disabled={busy} className={btnGhost}>Cancel</button>
        {!item.pr_number ? <button onClick={remove} disabled={busy} className={`${btnGhost} ml-auto`}>Delete</button> : null}
      </div>
    </div>
  );
}
