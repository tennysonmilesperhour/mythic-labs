"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { mailtoHref, type BillingDoc, type Business, type DocStatus } from "@/lib/billingTypes";
import { Chip, api, btnGhost, btnPrimary, inputBase } from "@/components/ProjectBits";
import { useToast } from "@/components/Toast";

export default function DocActions({ doc, business }: { doc: BillingDoc; business: Business }) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const set = async (status: DocStatus, confirmText?: string) => {
    if (confirmText && !confirm(confirmText)) return;
    setBusy(true);
    try {
      await api(`/api/billing/documents/${doc.id}`, "PATCH", { status });
      router.refresh();
    } catch (err) {
      toast({ message: (err as Error).message, tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const [asking, setAsking] = useState(false);
  const [address, setAddress] = useState("");
  const email = () => {
    if (!doc.client_email) {
      setAsking(true);
      return;
    }
    window.location.href = mailtoHref(doc, business);
  };
  const saveEmail = async () => {
    const to = address.trim();
    if (!to) return;
    setBusy(true);
    try {
      await api("/api/billing/clients", "POST", { project_id: doc.project_id, client_email: to });
      setAsking(false);
      router.refresh();
      window.location.href = mailtoHref({ ...doc, client_email: to }, business);
    } catch (err) {
      toast({ message: (err as Error).message, tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const isInvoice = doc.kind === "invoice";
  const removeDraft = async () => {
    if (!confirm(`Delete draft ${doc.number}?${isInvoice ? " Its work goes back to unbilled." : ""}`)) return;
    setBusy(true);
    try {
      await api(`/api/billing/documents/${doc.id}`, "DELETE");
      router.push("/billing");
    } catch (err) {
      toast({ message: (err as Error).message, tone: "error" });
      setBusy(false);
    }
  };
  if (doc.status === "void") return <Chip>void</Chip>;
  return (
    <>
      <Chip tone={doc.status === "paid" ? "solid" : doc.status === "sent" ? "accent" : "dim"}>{doc.status}</Chip>
      <button onClick={() => window.print()} className={btnGhost}>Print or save PDF</button>
      {asking ? (
        <form onSubmit={(e) => { e.preventDefault(); void saveEmail(); }} className="flex items-center gap-2">
          <input value={address} onChange={(e) => setAddress(e.target.value)} type="email" required autoFocus placeholder={`${doc.client_name}'s email`} aria-label="Client email" className={`${inputBase} w-56`} />
          <button type="submit" disabled={busy || !address.trim()} className={btnPrimary}>Save and email</button>
          <button type="button" onClick={() => setAsking(false)} className={btnGhost}>Cancel</button>
        </form>
      ) : (
        <button onClick={email} className={btnGhost}>Email client</button>
      )}
      {doc.status === "draft" ? <button onClick={() => set("sent")} disabled={busy} className={btnPrimary}>Mark sent</button> : null}
      {isInvoice && doc.status === "sent" ? <button onClick={() => set("paid")} disabled={busy} className={btnPrimary}>Mark paid</button> : null}
      {doc.status === "sent" ? <button onClick={() => set("draft")} disabled={busy} className={btnGhost}>Back to draft</button> : null}
      {doc.status === "paid" ? <button onClick={() => set("sent", `Mark ${doc.number} unpaid?`)} disabled={busy} className={btnGhost}>Undo paid</button> : null}
      {doc.status === "draft" ? <button onClick={removeDraft} disabled={busy} className={`${btnGhost} ml-auto`}>Delete draft</button> : null}
      {doc.status === "sent" ? (
        <button
          onClick={() => set("void", isInvoice ? `Void ${doc.number}? Its work goes back to unbilled.` : `Void ${doc.number}?`)}
          disabled={busy}
          className={`${btnGhost} ml-auto`}
        >
          Void
        </button>
      ) : null}
    </>
  );
}
