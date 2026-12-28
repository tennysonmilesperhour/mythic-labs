import { createHash, timingSafeEqual } from "node:crypto";
import { BadRequest, Unauthorized, body, handle, withRequestWrite } from "../../../../lib/api";
import { Conflict, NotFound, listMessages, sendMessage } from "../../../../lib/projects";

export const dynamic = "force-dynamic";
const author = "weekly-report-publisher";

function requirePublisher(req: Request): void {
  const token = process.env.PM_REPORT_PUBLISHER_TOKEN;
  const presented = /^Bearer ([^\s]+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token || token.length < 32 || token === process.env.PM_AGENT_TOKEN || !presented) {
    throw new Unauthorized("Report publisher authorization required.");
  }
  const hash = (value: string) => createHash("sha256").update(value).digest();
  if (!timingSafeEqual(hash(token), hash(presented))) {
    throw new Unauthorized("Report publisher authorization required.");
  }
}

function reportSubject(req: Request): { week: string; subject: string } {
  const week = new URL(req.url).searchParams.get("week") ?? "";
  if (!/^20\d{2}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(week)) {
    throw new BadRequest("Supply a week in YYYY-Www format.");
  }
  return { week, subject: `Mythic Labs weekly report: ${week}` };
}

async function lookup(subject: string) {
  return (await listMessages()).find((m) => m.kind === "report" && m.author === author && m.subject === subject);
}

function receipt(message: { id: string; body: string }, week: string) {
  return { id: message.id, week, sha256: createHash("sha256").update(message.body).digest("hex") };
}

export async function GET(req: Request) {
  return handle(async () => {
    requirePublisher(req);
    const { week, subject } = reportSubject(req);
    const report = await lookup(subject);
    if (!report) throw new NotFound("No publisher receipt for this week.");
    return receipt(report, week);
  });
}

export async function POST(req: Request) {
  return handle(async () => {
    requirePublisher(req);
    const { week, subject } = reportSubject(req);
    if (req.headers.get("idempotency-key") !== `weekly-report:${week}`) {
      throw new BadRequest("Supply the idempotency key weekly-report:YYYY-Www.");
    }
    const input = await body(req);
    if (!input || Object.keys(input).length !== 1 || typeof input.body !== "string") {
      throw new BadRequest("Supply only the report body.");
    }
    const reportBody = input.body.trim();
    if (!reportBody || reportBody.length > 20_000) {
      throw new BadRequest("The report body must contain 1 to 20,000 characters.");
    }
    return withRequestWrite(req, async () => {
      const existing = await lookup(subject);
      if (existing && existing.body !== reportBody) throw new Conflict("A report already exists for this week.");
      const report = existing ?? await sendMessage(author, { body: reportBody, kind: "report", subject });
      return receipt(report, week);
    });
  });
}
