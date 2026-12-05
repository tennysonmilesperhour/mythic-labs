// Client billing: the projects you bill, an estimate for each merged pull
// request, and the estimates and invoices made from them. Stored in billing.json.

import { BRAIN_OWNER, gh } from "./github";
import { Conflict, Invalid, NotFound } from "./projects";
import { mutate, newId, readSnapshot, type Snapshot } from "./store";
import {
  countLines,
  docLines,
  docTotal,
  estimateHours,
  nextDocNumber,
  type BillingClient,
  type BillingDoc,
  type BillingFile,
  type DocKind,
  type DocStatus,
  type LineCounts,
  type WorkItem,
} from "./billingTypes";

export type BillingProject = { id: string; name: string; repo: string | null };
export type BillingState = BillingFile & { projects: BillingProject[] };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);
/** New pull requests read per client per sync; the rest come on the next one. */
export const SYNC_BATCH = 25;

const str = (v: unknown, max: number, field: string): string => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw new Invalid(`${field} must be text`);
  const s = v.trim();
  if (s.length > max) throw new Invalid(`keep ${field} under ${max} characters`);
  return s;
};

const rateOf = (v: unknown, field = "rate"): number => {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 10000) throw new Invalid(`${field} must be a dollar amount per hour above 0`);
  return Math.round(n * 100) / 100;
};

const moneyOf = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 1_000_000) throw new Invalid("amount must be a dollar figure above 0");
  return Math.round(n * 100) / 100;
};

const hoursOf = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 1000) throw new Invalid("hours must be between 0 and 1000");
  return Math.round(n * 100) / 100;
};

/** owner/repo from "owner/repo", a GitHub URL, or a bare name (owned by the dashboard's GitHub account). */
export function parseRepo(repo: string | null, defaultOwner = BRAIN_OWNER): { owner: string; repo: string } | null {
  if (!repo) return null;
  const clean = repo.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/, "").replace(/\/+$/, "");
  const m = clean.match(/^([\w.-]+)\/([\w.-]+)/);
  if (m) return { owner: m[1], repo: m[2] };
  return /^[\w.-]+$/.test(clean) ? { owner: defaultOwner, repo: clean } : null;
}

function projectsOf(s: Snapshot): BillingProject[] {
  return Array.from(s.projects.values())
    .map((d) => ({ id: d.project.id, name: d.project.name, repo: d.project.repo }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getBilling(): Promise<BillingState> {
  const s = await readSnapshot();
  return { ...s.billing, projects: projectsOf(s) };
}

/** The client record for a project, or null when it is not client work. */
export async function clientFor(projectId: string): Promise<BillingClient | null> {
  return (await readSnapshot()).billing.clients.find((c) => c.project_id === projectId) || null;
}

// ─────────── clients ───────────

/** Put a project in the client work category, or change its rate and contact. */
export async function saveClient(input: Record<string, unknown>): Promise<BillingClient> {
  const projectId = str(input.project_id, 64, "project_id");
  if (!projectId) throw new Invalid("pick a project");
  const name = "client_name" in input ? str(input.client_name, 120, "client name") : undefined;
  const email = "client_email" in input ? str(input.client_email, 200, "client email") : undefined;
  if (email && !EMAIL_RE.test(email)) throw new Invalid("client email does not look like an email address");
  const since = "since" in input ? str(input.since, 10, "since") : undefined;
  if (since && !DATE_RE.test(since)) throw new Invalid("since must be a date (YYYY-MM-DD)");
  const rate = "rate" in input && input.rate !== "" && input.rate !== null ? rateOf(input.rate) : undefined;
  const mode = "mode" in input ? input.mode : undefined;
  if (mode !== undefined && mode !== "pr" && mode !== "time") throw new Invalid("mode must be pr or time");
  return mutate(
    (c) => `Billing: ${c.client_name || "client"} at $${c.rate}/h`,
    (s) => {
      const d = s.projects.get(projectId);
      if (!d) throw new NotFound(`no project ${projectId}`);
      let c = s.billing.clients.find((x) => x.project_id === projectId);
      const stamp = now();
      if (!c) {
        c = {
          project_id: projectId,
          client_name: name || d.project.name,
          client_email: email || "",
          rate: rate ?? s.billing.default_rate,
          since: since || today(),
          ...(mode === "time" ? { mode: "time" as const } : {}),
          created_at: stamp,
          updated_at: stamp,
        };
        s.billing.clients.push(c);
      } else {
        if (name !== undefined) c.client_name = name || d.project.name;
        if (email !== undefined) c.client_email = email;
        // Open paperwork (draft or sent) follows the client's current name and email; paid and void keep theirs.
        for (const doc of s.billing.documents) {
          if (doc.project_id !== projectId || (doc.status !== "draft" && doc.status !== "sent")) continue;
          doc.client_name = c.client_name;
          doc.client_email = c.client_email;
        }
        if (since) c.since = since;
        if (mode === "time") c.mode = "time";
        if (mode === "pr") delete c.mode;
        if (rate !== undefined && rate !== c.rate) {
          c.rate = rate;
          // Work not yet invoiced follows the new rate; invoices keep the rate they were made with.
          for (const w of s.billing.work) if (w.project_id === projectId && w.status !== "invoiced" && w.kind !== "expense") { w.rate = rate; w.updated_at = stamp; }
        }
        c.updated_at = stamp;
      }
      return c;
    }
  );
}

/** Take a project out of client work. Invoiced work and paperwork stay as records. */
export async function removeClient(projectId: string): Promise<{ removed: number }> {
  return mutate(
    (r) => `Billing: stop billing a project (${r.removed} unbilled items dropped)`,
    (s) => {
      const before = s.billing.clients.length;
      s.billing.clients = s.billing.clients.filter((c) => c.project_id !== projectId);
      if (s.billing.clients.length === before) throw new NotFound("that project is not client work");
      const keep = s.billing.work.filter((w) => w.project_id !== projectId || w.status === "invoiced");
      const removed = s.billing.work.length - keep.length;
      s.billing.work = keep;
      return { removed };
    }
  );
}

export async function saveSettings(input: Record<string, unknown>): Promise<BillingFile["business"] & { default_rate: number }> {
  const patch: Partial<BillingFile["business"]> = {};
  if ("name" in input) patch.name = str(input.name, 120, "business name");
  if ("email" in input) {
    patch.email = str(input.email, 200, "business email");
    if (patch.email && !EMAIL_RE.test(patch.email)) throw new Invalid("business email does not look like an email address");
  }
  if ("payment_note" in input) patch.payment_note = str(input.payment_note, 1000, "payment instructions");
  if ("payment_terms_days" in input) {
    const n = Number(input.payment_terms_days);
    if (!Number.isInteger(n) || n < 0 || n > 365) throw new Invalid("payment terms must be 0 to 365 days");
    patch.payment_terms_days = n;
  }
  const defaultRate = "default_rate" in input ? rateOf(input.default_rate, "default rate") : undefined;
  return mutate("Billing: settings", (s) => {
    Object.assign(s.billing.business, patch);
    if (defaultRate !== undefined) s.billing.default_rate = defaultRate;
    return { ...s.billing.business, default_rate: s.billing.default_rate };
  });
}

// ─────────── work ───────────

/** True while a work item can still be changed: not invoiced, or on an invoice that is still a draft. */
function editable(s: { billing: BillingFile }, w: WorkItem): boolean {
  if (w.status !== "invoiced") return true;
  const doc = s.billing.documents.find((d) => d.id === w.invoice_id);
  return !doc || doc.status === "draft";
}

/** Rebuild the lines and total of every draft that lists one of these work items. */
function refreshDrafts(s: { billing: BillingFile }, ids: Set<string>) {
  for (const doc of s.billing.documents) {
    if (doc.status !== "draft" || !doc.lines.some((l) => ids.has(l.work_id))) continue;
    const items = doc.lines.map((l) => s.billing.work.find((w) => w.id === l.work_id)).filter((w): w is WorkItem => !!w);
    doc.lines = docLines(items);
    doc.total = docTotal(doc.lines);
  }
}

/**
 * Edit work: description, date, hours or cost, rate and note, or exclude and include it.
 * Work on a draft invoice can be edited and the draft follows; once the invoice is sent it is frozen.
 */
export async function updateWork(ops: unknown): Promise<WorkItem[]> {
  if (!Array.isArray(ops) || !ops.length || ops.length > 200) throw new Invalid("send 1 to 200 items");
  const clean = ops.map((o) => {
    const op = o as Record<string, unknown>;
    const id = str(op.id, 64, "id");
    if (!id) throw new Invalid("each item needs an id");
    const status = op.status;
    if (status !== undefined && status !== "unbilled" && status !== "excluded") throw new Invalid("status must be unbilled or excluded");
    const title = op.title === undefined ? undefined : str(op.title, 300, "description");
    if (title === "") throw new Invalid("the description cannot be empty");
    const date = op.date === undefined ? undefined : str(op.date, 10, "date");
    if (date !== undefined && !DATE_RE.test(date)) throw new Invalid("date must be YYYY-MM-DD");
    return {
      id,
      status: status as "unbilled" | "excluded" | undefined,
      title,
      date,
      hours: op.hours === undefined ? undefined : hoursOf(op.hours),
      rate: op.rate === undefined ? undefined : rateOf(op.rate),
      note: op.note === undefined ? undefined : str(op.note, 500, "note"),
      amount: op.amount === undefined ? undefined : moneyOf(op.amount),
    };
  });
  return mutate(
    (r) => `Billing: edit ${r.length} work item${r.length === 1 ? "" : "s"}`,
    (s) => {
      const out = clean.map((op) => {
        const w = s.billing.work.find((x) => x.id === op.id);
        if (!w) throw new NotFound(`no work item ${op.id}`);
        if (!editable(s, w)) throw new Conflict(`"${w.title}" is on a sent invoice; move the invoice back to draft or void it to change it`);
        if (op.status) {
          if (w.status === "invoiced") throw new Conflict(`"${w.title}" is on a draft invoice; remove it from the draft first`);
          w.status = op.status;
        }
        if (op.title !== undefined) w.title = op.title;
        if (op.date !== undefined) w.merged_at = `${op.date}T12:00:00.000Z`;
        if (op.hours !== undefined && w.kind !== "expense") w.hours = op.hours;
        if (op.rate !== undefined && w.kind !== "expense") w.rate = op.rate;
        if (op.amount !== undefined && w.kind === "expense") w.amount = op.amount;
        if (op.note !== undefined) w.note = op.note;
        w.updated_at = now();
        return w;
      });
      refreshDrafts(s, new Set(out.map((w) => w.id)));
      return out;
    }
  );
}

/** Delete time or a cost entered by hand. Merged pull requests can only be excluded. */
export async function deleteWork(id: string): Promise<{ deleted: string }> {
  return mutate(
    () => "Billing: delete a hand-entered item",
    (s) => {
      const w = s.billing.work.find((x) => x.id === id);
      if (!w) throw new NotFound(`no work item ${id}`);
      if (w.pr_number) throw new Conflict("a merged pull request can be excluded, not deleted");
      if (!editable(s, w)) throw new Conflict(`"${w.title}" is on a sent invoice; move the invoice back to draft or void it first`);
      s.billing.work = s.billing.work.filter((x) => x.id !== id);
      for (const doc of s.billing.documents) {
        if (doc.status !== "draft" || !doc.lines.some((l) => l.work_id === id)) continue;
        doc.lines = doc.lines.filter((l) => l.work_id !== id);
        doc.total = docTotal(doc.lines);
      }
      return { deleted: id };
    }
  );
}

const ZERO_COUNTS: LineCounts = {
  code: { files: 0, additions: 0, deletions: 0 },
  tests: { files: 0, additions: 0, deletions: 0 },
  docs: { files: 0, additions: 0, deletions: 0 },
  skipped: { files: 0, additions: 0, deletions: 0 },
};

/** Record time by hand (calls, prompting, review) or a fixed cost such as hosting. */
export async function addManualWork(input: Record<string, unknown>): Promise<WorkItem> {
  const projectId = str(input.project_id, 64, "project_id");
  const expense = input.kind === "expense";
  const title = str(input.title, 300, "description");
  if (!title) throw new Invalid(expense ? "describe the cost" : "describe the work");
  const hours = expense ? 0 : hoursOf(input.hours);
  if (!expense && hours <= 0) throw new Invalid("hours must be above 0");
  const cost = expense ? moneyOf(input.amount) : undefined;
  const date = str(input.date, 10, "date") || today();
  if (!DATE_RE.test(date)) throw new Invalid("date must be YYYY-MM-DD");
  const note = str(input.note, 500, "note");
  return mutate(
    (w) => (w.kind === "expense" ? `Billing: $${w.amount} cost, ${w.title}` : `Billing: ${w.hours} h by hand, ${w.title}`),
    (s) => {
      const client = s.billing.clients.find((c) => c.project_id === projectId);
      if (!client) throw new NotFound("that project is not client work");
      const stamp = now();
      const w: WorkItem = {
        id: newId(),
        project_id: projectId,
        repo: "",
        pr_number: 0,
        pr_url: "",
        title,
        author: "me",
        merged_at: `${date}T12:00:00.000Z`,
        counts: structuredClone(ZERO_COUNTS),
        estimate_hours: hours,
        hours,
        rate: expense ? 0 : client.rate,
        status: "unbilled",
        ...(expense ? { kind: "expense" as const, amount: cost } : {}),
        invoice_id: null,
        note,
        created_at: stamp,
        updated_at: stamp,
      };
      s.billing.work.push(w);
      return w;
    }
  );
}

type FetchedPull = {
  repo: string;
  number: number;
  url: string;
  title: string;
  author: string;
  bot: boolean;
  merged_at: string;
  counts: LineCounts;
};

/** Merged pull requests on the client's repo since its start date that are not recorded yet. */
async function fetchNewPulls(client: BillingClient, repoName: string, known: Set<string>): Promise<{ pulls: FetchedPull[]; more: boolean }> {
  const r = parseRepo(repoName);
  if (!r) throw new Error(`the project's repo "${repoName}" is not owner/name`);
  const found: Array<{ number: number; url: string; title: string; author: string; bot: boolean; merged_at: string }> = [];
  for (let page = 1; page <= 5; page++) {
    const res = await gh().pulls.list({ owner: r.owner, repo: r.repo, state: "closed", sort: "updated", direction: "desc", per_page: 100, page });
    for (const p of res.data) {
      if (!p.merged_at || p.merged_at.slice(0, 10) < client.since) continue;
      if (known.has(`${client.project_id}:${r.owner}/${r.repo}#${p.number}`.toLowerCase())) continue;
      found.push({ number: p.number, url: p.html_url, title: p.title, author: p.user?.login || "unknown", bot: p.user?.type === "Bot", merged_at: p.merged_at });
    }
    const last = res.data[res.data.length - 1];
    // Sorted by last update: once a page reaches back past the start date, older pages cannot hold newer merges.
    if (res.data.length < 100 || !last || last.updated_at.slice(0, 10) < client.since) break;
  }
  found.sort((a, b) => a.merged_at.localeCompare(b.merged_at));
  const batch = found.slice(0, SYNC_BATCH);
  const pulls: FetchedPull[] = [];
  for (const p of batch) {
    const files = await gh().paginate(gh().pulls.listFiles, { owner: r.owner, repo: r.repo, pull_number: p.number, per_page: 100 });
    pulls.push({ ...p, repo: `${r.owner}/${r.repo}`, counts: countLines(files.map((f) => ({ filename: f.filename, additions: f.additions, deletions: f.deletions }))) });
  }
  return { pulls, more: found.length > batch.length };
}

export type SyncResult = {
  added: Array<{ project_id: string; title: string; pr_url: string; hours: number }>;
  errors: Array<{ project_id: string; error: string }>;
  more: boolean;
};

/** Record every newly merged pull request on a client project, with its estimate. */
export async function syncBilling(): Promise<SyncResult> {
  const s = await readSnapshot();
  const known = new Set(s.billing.work.filter((w) => w.pr_number > 0).map((w) => `${w.project_id}:${w.repo}#${w.pr_number}`.toLowerCase()));
  const fetched: Array<{ client: BillingClient; pulls: FetchedPull[] }> = [];
  const errors: SyncResult["errors"] = [];
  let more = false;
  for (const client of s.billing.clients) {
    const repo = s.projects.get(client.project_id)?.project.repo;
    if (!repo) {
      errors.push({ project_id: client.project_id, error: "the project has no repo, so there are no pull requests to read" });
      continue;
    }
    try {
      const res = await fetchNewPulls(client, repo, known);
      if (res.pulls.length) fetched.push({ client, pulls: res.pulls });
      more ||= res.more;
    } catch (err) {
      const status = (err as { status?: number }).status;
      errors.push({
        project_id: client.project_id,
        error: status === 404 || status === 403 ? `GitHub refused ${repo} (${status}); the dashboard's GitHub token needs read access to it` : (err as Error).message,
      });
    }
  }
  if (!fetched.length) return { added: [], errors, more };
  const added = await mutate<SyncResult["added"]>(
    (r) => `Billing: ${r.length} merged pull request${r.length === 1 ? "" : "s"} estimated`,
    (draft) => {
      const have = new Set(draft.billing.work.filter((w) => w.pr_number > 0).map((w) => `${w.project_id}:${w.repo}#${w.pr_number}`.toLowerCase()));
      const out: SyncResult["added"] = [];
      for (const { client, pulls } of fetched) {
        const current = draft.billing.clients.find((c) => c.project_id === client.project_id);
        if (!current) continue;
        for (const p of pulls) {
          if (have.has(`${client.project_id}:${p.repo}#${p.number}`.toLowerCase())) continue;
          const hours = estimateHours(p.counts);
          const stamp = now();
          draft.billing.work.push({
            id: newId(),
            project_id: client.project_id,
            repo: p.repo,
            pr_number: p.number,
            pr_url: p.url,
            title: p.title,
            author: p.author,
            merged_at: p.merged_at,
            counts: p.counts,
            estimate_hours: hours,
            hours,
            rate: current.rate,
            // Dependency bots are not your hours, and a client billed by your time pays for time entered by hand.
            // Both stay listed so you can include one.
            status: p.bot || current.mode === "time" ? "excluded" : "unbilled",
            invoice_id: null,
            note: p.bot ? "Opened by a bot" : current.mode === "time" ? "Billed by your time; add it with Add time" : "",
            created_at: stamp,
            updated_at: stamp,
          });
          out.push({ project_id: client.project_id, title: p.title, pr_url: p.url, hours });
        }
      }
      return out;
    }
  );
  return { added, errors, more };
}

// ─────────── estimates and invoices ───────────

/** Make an estimate or an invoice from unbilled work on one client project. An invoice marks its work invoiced. */
export async function createDocument(input: Record<string, unknown>): Promise<BillingDoc> {
  const kind = input.kind as DocKind;
  if (kind !== "estimate" && kind !== "invoice") throw new Invalid("kind must be estimate or invoice");
  const ids = Array.isArray(input.work_ids) ? input.work_ids.filter((x): x is string => typeof x === "string") : [];
  if (!ids.length) throw new Invalid("select the work to include");
  const notes = str(input.notes, 2000, "notes");
  return mutate(
    (d) => `Billing: ${d.kind} ${d.number} for ${d.client_name}, $${d.total}`,
    (s) => {
      const items = ids.map((id) => {
        const w = s.billing.work.find((x) => x.id === id);
        if (!w) throw new NotFound(`no work item ${id}`);
        if (w.status !== "unbilled") throw new Conflict(`"${w.title}" is ${w.status}, not unbilled`);
        return w;
      });
      const projectId = items[0].project_id;
      if (items.some((w) => w.project_id !== projectId)) throw new Invalid("one client per document; select work from a single project");
      const client = s.billing.clients.find((c) => c.project_id === projectId);
      if (!client) throw new Conflict("that project is not client work any more");
      const lines = docLines(items);
      const stamp = now();
      const issued = stamp.slice(0, 10);
      const due = new Date(`${issued}T12:00:00Z`);
      due.setUTCDate(due.getUTCDate() + s.billing.business.payment_terms_days);
      const doc: BillingDoc = {
        id: newId(),
        kind,
        number: nextDocNumber(s.billing.documents, kind, Number(issued.slice(0, 4))),
        project_id: projectId,
        client_name: client.client_name,
        client_email: client.client_email,
        issued_on: issued,
        due_on: kind === "invoice" ? due.toISOString().slice(0, 10) : null,
        lines,
        total: docTotal(lines),
        notes,
        status: "draft",
        created_at: stamp,
        sent_at: null,
        paid_at: null,
      };
      s.billing.documents.push(doc);
      if (kind === "invoice") for (const w of items) { w.status = "invoiced"; w.invoice_id = doc.id; w.updated_at = stamp; }
      return doc;
    }
  );
}

const NEXT: Record<DocKind, DocStatus[]> = { estimate: ["draft", "sent", "void"], invoice: ["draft", "sent", "paid", "void"] };

/**
 * Change an estimate or invoice.
 * - status: draft, sent, paid or void, in either direction (back to draft, or paid back to sent). Void is final;
 *   voiding an invoice returns its work to unbilled.
 * - notes at any time.
 * - While a draft: issued_on, due_on, add_work_ids and remove_work_ids (removed invoice work goes back to unbilled).
 */
export async function updateDocument(id: string, input: Record<string, unknown>): Promise<BillingDoc> {
  const status = input.status as DocStatus | undefined;
  const notes = "notes" in input ? str(input.notes, 2000, "notes") : undefined;
  const issued = "issued_on" in input ? str(input.issued_on, 10, "issue date") : undefined;
  if (issued !== undefined && !DATE_RE.test(issued)) throw new Invalid("issue date must be YYYY-MM-DD");
  const due = "due_on" in input ? str(input.due_on, 10, "due date") : undefined;
  if (due && !DATE_RE.test(due)) throw new Invalid("due date must be YYYY-MM-DD");
  const ids = (k: string) => (Array.isArray(input[k]) ? (input[k] as unknown[]).filter((x): x is string => typeof x === "string") : []);
  const add = ids("add_work_ids");
  const remove = ids("remove_work_ids");
  const editsLines = issued !== undefined || due !== undefined || add.length > 0 || remove.length > 0;
  return mutate(
    (d) => `Billing: ${d.number} ${status ? `marked ${d.status}` : "edited"}`,
    (s) => {
      const doc = s.billing.documents.find((d) => d.id === id);
      if (!doc) throw new NotFound(`no estimate or invoice ${id}`);
      if (doc.status === "void") throw new Conflict(`${doc.number} is void; make a new one instead`);
      const stamp = now();
      if (status && status !== doc.status) {
        if (!NEXT[doc.kind].includes(status)) throw new Invalid(`an ${doc.kind} can be ${NEXT[doc.kind].join(", ")}`);
        if (status === "sent") doc.sent_at ||= stamp;
        if (status === "draft") doc.sent_at = null;
        if (status === "paid") { doc.paid_at = stamp; doc.sent_at ||= stamp; }
        if (status !== "paid") doc.paid_at = null;
        if (status === "void" && doc.kind === "invoice") {
          for (const w of s.billing.work) if (w.invoice_id === doc.id) { w.status = "unbilled"; w.invoice_id = null; w.updated_at = stamp; }
        }
        doc.status = status;
      }
      if (notes !== undefined) doc.notes = notes;
      if (editsLines) {
        if (doc.status !== "draft") throw new Conflict(`${doc.number} is ${doc.status}; move it back to draft to change it`);
        if (issued !== undefined) doc.issued_on = issued;
        if (due !== undefined && doc.kind === "invoice") doc.due_on = due || null;
        const drop = new Set(remove);
        for (const wid of remove) {
          const w = s.billing.work.find((x) => x.id === wid);
          if (w && w.invoice_id === doc.id) { w.status = "unbilled"; w.invoice_id = null; w.updated_at = stamp; }
        }
        const keep = doc.lines.map((l) => l.work_id).filter((wid) => !drop.has(wid));
        for (const wid of add) {
          if (keep.includes(wid)) continue;
          const w = s.billing.work.find((x) => x.id === wid);
          if (!w) throw new NotFound(`no work item ${wid}`);
          if (w.project_id !== doc.project_id) throw new Invalid("one client per document; that work is on another project");
          if (w.status !== "unbilled") throw new Conflict(`"${w.title}" is ${w.status}, not unbilled`);
          if (doc.kind === "invoice") { w.status = "invoiced"; w.invoice_id = doc.id; w.updated_at = stamp; }
          keep.push(wid);
        }
        if (!keep.length) throw new Invalid(`${doc.number} needs at least one line; delete the draft instead`);
        const items = keep.map((wid) => s.billing.work.find((w) => w.id === wid)).filter((w): w is WorkItem => !!w);
        doc.lines = docLines(items);
        doc.total = docTotal(doc.lines);
      } else if (doc.status === "draft") {
        refreshDrafts(s, new Set(doc.lines.map((l) => l.work_id)));
      }
      return doc;
    }
  );
}

/** Delete a draft outright. Its invoice work goes back to unbilled; sent paperwork can only be voided. */
export async function deleteDocument(id: string): Promise<{ deleted: string; number: string }> {
  return mutate(
    (r) => `Billing: delete draft ${r.number}`,
    (s) => {
      const doc = s.billing.documents.find((d) => d.id === id);
      if (!doc) throw new NotFound(`no estimate or invoice ${id}`);
      if (doc.status !== "draft") throw new Conflict(`${doc.number} is ${doc.status}; only a draft can be deleted (void it instead)`);
      const stamp = now();
      for (const w of s.billing.work) if (w.invoice_id === doc.id) { w.status = "unbilled"; w.invoice_id = null; w.updated_at = stamp; }
      s.billing.documents = s.billing.documents.filter((d) => d.id !== id);
      return { deleted: id, number: doc.number };
    }
  );
}
