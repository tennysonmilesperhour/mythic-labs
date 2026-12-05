// End-to-end smoke test for the git-backed store and the agent API.
// Start the fake (node scripts/fake-github.mjs), then the app with
//   GITHUB_TOKEN=fake PM_GITHUB_API_URL=http://localhost:4010 PM_DATA_OWNER=o PM_DATA_REPO=r PM_DATA_BRANCH=main \
//   PM_AGENT_API_ENABLED=true PM_AGENT_TOKEN=smoke-token npm run build && npm start
// and run: node scripts/smoke.mjs [http://localhost:3000]
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const identitySource = await readFile(new URL('../lib/importIdentity.ts', import.meta.url), 'utf8');
const identityJs = ts.transpileModule(identitySource, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const { sameResolvedOwner, nameMatchCompatible, validImportProjectKey, safeImportSourceUrl, importEntryIdentity, validImportDate, projectNameIsAmbiguous } = await import(`data:text/javascript;base64,${Buffer.from(identityJs).toString('base64')}`);
const B = (process.argv[2] || 'http://localhost:3000') + '/api';
const json = { 'content-type': 'application/json' };
const agent = (a) => ({ ...json, authorization: 'Bearer smoke-token', 'x-agent': a });
const call = async (path, method = 'GET', body, headers = json) => {
  const r = await fetch(B + path, { method, headers, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
let failed = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${extra ? ` (${extra})` : ''}`);
  if (!ok) failed++;
};

check('new category does not suppress its task or entry rows', !sameResolvedOwner(undefined, undefined) && !sameResolvedOwner(undefined, { id: 'new-project' }));
check('existing task and entry dedupe only within the resolved project', sameResolvedOwner({ id: 'same' }, { id: 'same' }) && !sameResolvedOwner({ id: 'one' }, { id: 'two' }));
check('explicit repo mismatch blocks same-name category fallback', !nameMatchCompatible('owner', 'repo-b', 'owner', 'repo-a') && nameMatchCompatible(undefined, undefined, null, null));
check('malformed project keys are rejected before mapping', !validImportProjectKey(undefined, 'Name') && !validImportProjectKey(' key ', 'Name') && validImportProjectKey('key', 'Name'));
check('import evidence links accept HTTPS and reject unsafe schemes or embedded credentials', safeImportSourceUrl('https://drive.google.com/drive/folders/example') && !safeImportSourceUrl('javascript:alert(1)') && !safeImportSourceUrl('https://user:pass@example.com/path'));
check('stable entry source key is independent of shared evidence URLs', importEntryIdentity('entry-a') !== importEntryIdentity('entry-b') && importEntryIdentity('entry-a') === importEntryIdentity('entry-a'));
check('import entry dates require valid YYYY-MM-DD strings', validImportDate('2026-10-27') && !validImportDate(20261027) && !validImportDate({}) && !validImportDate('2026-02-30'));
check('unique source or repository match wins over duplicate display names', !projectNameIsAmbiguous(true, 3) && projectNameIsAmbiguous(false, 2));
const logTabsSource = await readFile(new URL('../app/projects/[id]/LogTabs.tsx', import.meta.url), 'utf8');
check('evidence links render on decision and note cards as well as changelog', (logTabsSource.match(/<EvidenceSource href=\{e\.evidence_url\} \/>/g) || []).length === 2);

const stamp = Date.now().toString(36);
// Calendar dates in the owner's timezone, including DST boundaries.
const localDay = new Intl.DateTimeFormat("en-CA", {timeZone:"America/Denver",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const dayPlus = (n) => new Date(new Date(`${localDay}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0,10);
const commitCount = async () => (await (await fetch('http://localhost:4010/__stats')).json()).commits;
const fileAtHead = async (path) => (await (await fetch(`http://localhost:4010/__test/file?path=${encodeURIComponent(path)}`)).json()).content;
const sourceKeyOne = await call('/projects', 'POST', { name: `Life one ${stamp}`, source_key: ' life:inventory-1 ' });
const sourceKeyDuplicate = await call('/projects', 'POST', { name: `Life duplicate ${stamp}`, source_key: 'life:inventory-1' });
check('repo-less project source keys are trimmed and deduplicated', sourceKeyOne.body.created?.length === 1 && sourceKeyDuplicate.body.created?.length === 0 && sourceKeyDuplicate.body.failed?.length === 1);
const sourceKeyTwo = await call('/projects', 'POST', { name: `Life two ${stamp}`, source_key: 'life:inventory-2' });
const changedSourceKey = await call(`/projects/${sourceKeyTwo.body.created[0].id}`, 'PATCH', { source_key: ' life:inventory-1 ' });
check('project update cannot claim another source key', changedSourceKey.status === 409);
const idem = `smoke-${stamp}`;
const idempotentPayload = { name: `Receipt ${stamp}`, status: 'active' };
const firstReceipt = await call('/projects', 'POST', idempotentPayload, { ...json, 'Idempotency-Key': idem });
const replayReceipt = await call('/projects', 'POST', idempotentPayload, { ...json, 'Idempotency-Key': idem });
check('same idempotency key replays the original result', firstReceipt.body.created?.[0]?.id === replayReceipt.body.created?.[0]?.id);
const reusedKey = await call('/projects', 'POST', { ...idempotentPayload, name: `Different ${stamp}` }, { ...json, 'Idempotency-Key': idem });
check('same key with different payload is rejected', reusedKey.status === 409);
const receipts = JSON.parse(await fileAtHead('operations.json')).items;
check('receipts carry the time they were written, so old ones can be dropped', typeof receipts[idem]?.at === 'string' && !Number.isNaN(Date.parse(receipts[idem].at)));
const { body: made } = await call('/projects', 'POST', { name: `Smoke ${stamp}`, status: 'active', agents: [] });
const pid = made.created[0].id;
const { body: importProject } = await call('/projects', 'POST', { name: `Import smoke ${stamp}`, status: 'active', agents: [] });
const importPid = importProject.created[0].id;
const importKey = `inventory:${stamp}:batch-1`;
const importedPayload = { items: [
  { source_key: `inventory:${stamp}:one`, title: 'Imported one', status: 'todo' },
  { source_key: `inventory:${stamp}:two`, title: 'Imported two', status: 'blocked', notes: 'Needs owner review' },
] };
const imported = await call(`/projects/${importPid}/tasks`, 'POST', importedPayload, { ...json, 'Idempotency-Key': importKey });
const importedReplay = await call(`/projects/${importPid}/tasks`, 'POST', importedPayload, { ...json, 'Idempotency-Key': importKey });
check('task batch writes atomically and idempotent replay returns original IDs',
  imported.body.created?.length === 2 && importedReplay.body.created?.map(t => t.id).join(',') === imported.body.created.map(t => t.id).join(','));
const importedConflict = await call(`/projects/${importPid}/tasks`, 'POST', { items: [{ source_key: `inventory:${stamp}:changed`, title: 'Changed' }] }, { ...json, 'Idempotency-Key': importKey });
check('task batch rejects reused idempotency key with different payload', importedConflict.status === 409);
const importedDedup = await call(`/projects/${importPid}/tasks`, 'POST', { items: [{ source_key: `inventory:${stamp}:one`, title: 'Would overwrite' }] });
check('stable task source key prevents duplicate on a new import operation', importedDedup.body.created?.length === 0 && importedDedup.body.skipped === 1);
const crossProjectKey = await call(`/projects/${pid}/tasks`, 'POST', { items: [{ source_key: `inventory:${stamp}:one`, title: 'Wrong mapping' }] });
check('task source key cannot be silently mapped into a second project', crossProjectKey.status === 409);
const taskCountBeforeInvalidImport = (await call(`/projects/${importPid}`)).body.tasks.length;
const invalidBatch = await call(`/projects/${importPid}/tasks`, 'POST', { items: [
  { source_key: `inventory:${stamp}:three`, title: 'Must roll back' },
  { title: 'Missing source key' },
] });
check('invalid task batch writes nothing', invalidBatch.status === 400 && (await call(`/projects/${importPid}`)).body.tasks.length === taskCountBeforeInvalidImport);
const freshCategory = await call('/projects', 'POST', { name: `Fresh import category ${stamp}`, source_key: `category:fresh-${stamp}`, status: 'planned' });
const freshCategoryId = freshCategory.body.created?.[0]?.id;
const freshTaskImport = await call(`/projects/${freshCategoryId}/tasks`, 'POST', { items: [{ source_key: `inventory:${stamp}:fresh`, title: 'Fresh category task', status: 'todo' }] }, { ...json, 'Idempotency-Key': `fresh-task-${stamp}` });
const freshSourceUrl = `https://drive.google.com/drive/folders/${stamp}`;
const entryA = importEntryIdentity(`entry-a:${stamp}`);
const entryB = importEntryIdentity(`entry-b:${stamp}`);
const freshEntryImport = await call(`/projects/${freshCategoryId}/entries`, 'POST', { items: [
  { kind: 'note', title: 'Fresh category report A', body: 'Report preview import check', source_url: entryA, evidence_url: freshSourceUrl },
  { kind: 'note', title: 'Fresh category report B', body: 'Second record with same evidence folder', source_url: entryB, evidence_url: freshSourceUrl },
] }, { ...json, 'Idempotency-Key': `fresh-entry-${stamp}` });
const changedEvidenceRetry = await call(`/projects/${freshCategoryId}/entries`, 'POST', { items: [
  { kind: 'note', title: 'Fresh category report A revised', body: 'Same import identity with updated evidence', source_url: entryA, evidence_url: `${freshSourceUrl}/revised` },
] }, { ...json, 'Idempotency-Key': `fresh-entry-retry-${stamp}` });
const freshCategoryReadback = await call(`/projects/${freshCategoryId}`);
check('new category accepts its task and report entry and reads both back',
  freshTaskImport.body.created?.length === 1 && freshEntryImport.body.created?.length === 2 &&
  freshCategoryReadback.body.tasks?.some((t) => t.source_key === `inventory:${stamp}:fresh`) &&
  freshCategoryReadback.body.entries?.filter((e) => e.evidence_url === freshSourceUrl).length === 2 &&
  freshCategoryReadback.body.entries?.some((e) => e.source_url === entryA));
check('replaying a stable entry key with changed evidence does not duplicate it', changedEvidenceRetry.body.created?.length === 0 && changedEvidenceRetry.body.skipped === 1 && (await call(`/projects/${freshCategoryId}`)).body.entries.filter((e) => e.source_url === entryA).length === 1);
await call(`/projects/${importPid}`, 'DELETE');
const { body: paused } = await call('/projects', 'POST', { name: `Paused ${stamp}`, status: 'paused', agents: [] });
const { body: pausedTask } = await call(`/projects/${paused.created[0].id}/tasks`, 'POST', { title: 'Must not be claimed' });
const pausedClaim = await call(`/agent/tasks/${pausedTask.task.id}/claim`, 'POST', undefined, agent('a1'));
check('paused project task cannot be claimed', pausedClaim.status === 409);
const { body: dep } = await call(`/projects/${pid}/tasks`, 'POST', { title: 'First', acceptance: 'exists', source_key: `should-ignore:${stamp}` });
check('manual task creation cannot claim an import source key', !dep.task.source_key);
const { body: after } = await call(`/projects/${pid}/tasks`, 'POST', { title: 'Second', agent: 'a2', depends_on: [dep.task.id] });

const statsBeforeAgentTask = await (await fetch('http://localhost:4010/__stats')).json();
const atomicAgentTask = await call(`/agent/projects/${pid}/tasks`, 'POST', { title: 'Agent-created' }, agent('a1'));
const statsAfterAgentTask = await (await fetch('http://localhost:4010/__stats')).json();
check('agent task and progress entry use one Git commit', atomicAgentTask.status === 200 && statsAfterAgentTask.commits === statsBeforeAgentTask.commits + 1);
const tasksBeforeInvalidParent = (await call(`/projects/${pid}`)).body.tasks.length;
const invalidAgentTask = await call(`/agent/projects/${pid}/tasks`, 'POST', { title: 'Invalid child', parent_id: 'not-in-this-project' }, agent('a1'));
check('invalid agent parent is rejected without creating a task', invalidAgentTask.status === 404 && (await call(`/projects/${pid}`)).body.tasks.length === tasksBeforeInvalidParent);

const unassignedClaim = await call(`/agent/tasks/${dep.task.id}/claim`, 'POST', undefined, agent('a1'));
const unassignedReport = await call(`/agent/tasks/${dep.task.id}`, 'PATCH', { status: 'doing' }, agent('a1'));
check('unassigned tasks cannot be claimed or reported without owner approval', unassignedClaim.status === 409 && unassignedReport.status === 409);
for (const assigned of ['', '&assigned=0', '&assigned=1']) {
  const unassignedNext = await call(`/agent/next?project=${pid}${assigned}`, 'GET', undefined, agent('a1'));
  check(`next never returns unassigned work (${assigned || 'default'})`, unassignedNext.body.task === null);
}
await call(`/agent/tasks/${dep.task.id}/offer`, 'POST', { note: 'Implement and test it' }, agent('a1'));
check('an open offer is not permission to claim', (await call(`/agent/tasks/${dep.task.id}/claim`, 'POST', undefined, agent('a1'))).status === 409);
const approveFirst = await call('/approvals', 'POST', { items: [{ kind: 'offer', id: dep.task.id, action: 'approve' }] });
check('owner approval assigns offered work', approveFirst.body.results[0].ok);
const next1 = await call(`/agent/next?project=${pid}`, 'GET', undefined, agent('a1'));
check('next returns the unblocked task', next1.body.task?.id === dep.task.id, next1.body.task?.title);

const claims = await Promise.all(['a1', 'a2', 'a3', 'a4', 'a5'].map((a) =>
  call(`/agent/tasks/${dep.task.id}/claim`, 'POST', undefined, agent(a))));
const wins = claims.filter((c) => c.status === 200).length;
check('only the approved agent wins parallel claims', wins === 1, `${wins} won`);
check('losers get 409', claims.filter((c) => c.status === 409).length === 4);

const early = await call(`/agent/tasks/${after.task.id}/claim`, 'POST', undefined, agent('a2'));
check('claiming a task with an open dependency is 409', early.status === 409);

const { body: restrictedProject } = await call('/projects', 'POST', { name: `Restricted ${stamp}`, status: 'active', agents: ['allowed-agent'] });
const { body: restrictedTask } = await call(`/projects/${restrictedProject.created[0].id}/tasks`, 'POST', { title: 'Assigned outside project', agent: 'outside-agent' });
const excludedNext = await call(`/agent/next?project=${restrictedProject.created[0].id}`, 'GET', undefined, agent('outside-agent'));
check('next task does not return an assignment the agent cannot claim', excludedNext.body.task === null);
const { body: listedTask } = await call(`/projects/${restrictedProject.created[0].id}/tasks`, 'POST', { title: 'Assigned to listed agent', agent: 'allowed-agent' });
const allowedNext = await call(`/agent/next?project=${restrictedProject.created[0].id}`, 'GET', undefined, agent('allowed-agent'));
check('project-listed agent can receive the assigned task', allowedNext.body.task?.id === listedTask.task.id);

const winner = claims.find((c) => c.status === 200).body.task.agent;
const startedCount = (await call(`/projects/${pid}`)).body.entries.filter((e) => e.title === 'Started: First').length;
await call(`/agent/tasks/${dep.task.id}/claim`, 'POST', undefined, agent(winner));
const startedAgainCount = (await call(`/projects/${pid}`)).body.entries.filter((e) => e.title === 'Started: First').length;
check('same agent claim retry does not duplicate Started log', startedCount === 1 && startedAgainCount === 1);
const otherReport = await call(`/agent/tasks/${dep.task.id}`, 'PATCH', { status: 'done' }, agent(winner === 'a1' ? 'a2' : 'a1'));
check('another agent cannot report a claimed task', otherReport.status === 409);
const done = await call(`/agent/tasks/${dep.task.id}`, 'PATCH', { status: 'done', note: 'smoke' }, agent(winner));
check('winner can finish', done.status === 200);
const next2 = await call(`/agent/next?project=${pid}`, 'GET', undefined, agent('a2'));
check('dependent task becomes ready', next2.body.task?.id === after.task.id);

const burst = await Promise.all(Array.from({ length: 8 }, (_, i) =>
  call(`/projects/${pid}/tasks`, 'POST', { title: `burst ${i}` })));
const detail = (await call(`/projects/${pid}`)).body;
check('8 parallel writes all persist', detail.tasks.filter((t) => t.title.startsWith('burst')).length === 8,
  burst.map((b) => b.status).join(','));
check('progress entries logged', detail.entries.filter((e) => e.kind === 'progress').length >= 2);

await call(`/projects/${pid}`, 'DELETE');
check('project deleted', (await call(`/projects/${pid}`)).status === 404);

// ─── planning fields, inbox, bulk edits, undo, comments, search, history, feeds ───
const { body: planProject } = await call('/projects', 'POST', { name: `Planning ${stamp}`, status: 'active', agents: [], summary: 'before' });
const planPid = planProject.created[0].id;
const badEstimate = await call(`/projects/${planPid}/tasks`, 'POST', { title: 'Bad estimate', estimate: -3 });
const badRecurrence = await call(`/projects/${planPid}/tasks`, 'POST', { title: 'Bad recurrence', recurrence: 'fortnightly' });
const badDate = await call(`/projects/${planPid}/tasks`, 'POST', { title: 'Bad date', planned_for: 'tomorrow' });
check('invalid estimate, recurrence and planned_for are rejected', badEstimate.status === 400 && badRecurrence.status === 400 && badDate.status === 400);
const { body: weekly } = await call(`/projects/${planPid}/tasks`, 'POST', { title: 'Weekly dependency update', recurrence: 'weekly', due_date: dayPlus(1), estimate: 3, labels: ['chore', '#ops', 'chore'] });
check('labels are deduplicated and stripped of #', JSON.stringify(weekly.task.labels) === JSON.stringify(['chore', 'ops']) && weekly.task.estimate === 3);
const finished = await call(`/tasks/${weekly.task.id}`, 'PATCH', { status: 'done' });
check('finishing a recurring task spawns the next occurrence a week later',
  finished.status === 200 && finished.body.task.status === 'done' && finished.body.task.recurrence === null &&
  finished.body.spawned?.status === 'todo' && finished.body.spawned.due_date === dayPlus(8) && finished.body.spawned.recurrence === 'weekly' && finished.body.spawned.estimate === 3);
const reopened = await call(`/tasks/${weekly.task.id}`, 'PATCH', { status: 'todo' });
const refinished = await call(`/tasks/${weekly.task.id}`, 'PATCH', { status: 'done' });
check('a reopened occurrence does not spawn twice', reopened.status === 200 && refinished.body.spawned === null);
const { body: a } = await call(`/projects/${planPid}/tasks`, 'POST', { title: 'Bulk A' });
const { body: bTask } = await call(`/projects/${planPid}/tasks`, 'POST', { title: 'Bulk B' });
const { body: child } = await call(`/projects/${planPid}/tasks`, 'POST', { title: 'Bulk B child', parent_id: bTask.task.id });
const commitsBeforeBulk = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
const bulk = await call('/tasks', 'PATCH', { items: [{ id: a.task.id, priority: 'high', planned_for: '2026-11-01' }, { id: bTask.task.id, agent: 'claude-code', estimate: 5 }] });
const commitsAfterBulk = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
check('bulk patch edits several tasks in one commit', bulk.status === 200 && bulk.body.tasks.length === 2 && bulk.body.tasks[0].priority === 'high' && bulk.body.tasks[1].agent === 'claude-code' && commitsAfterBulk === commitsBeforeBulk + 1);
const bulkInvalid = await call('/tasks', 'PATCH', { items: [{ id: a.task.id, priority: 'low' }, { id: 'missing-task', priority: 'low' }] });
check('bulk patch with one bad id writes nothing', bulkInvalid.status === 404 && (await call(`/projects/${planPid}`)).body.tasks.find((t) => t.id === a.task.id).priority === 'high');
const { body: ownerLate } = await call(`/projects/${planPid}/tasks`, 'POST', { title: 'Owner step, overdue', agent: 'me', due_date: dayPlus(-2) });
const hubAwake = (await call('/projects')).body;
const snoozed = await call(`/tasks/${ownerLate.task.id}`, 'PATCH', { snoozed_until: dayPlus(5) });
const hubSnoozed = (await call('/projects')).body;
const inHub = (hub, id) => ({ today: hub.today.some((t) => t.id === id), mine: hub.mine.some((t) => t.id === id), attention: hub.attention.some((x) => x.task_id === id), overdue: hub.projects.find((p) => p.id === planPid).stats.overdue });
check('an overdue owner step is on today, in my tasks and in attention until it is snoozed',
  JSON.stringify(inHub(hubAwake, ownerLate.task.id)) === JSON.stringify({ today: true, mine: true, attention: true, overdue: 1 }) && snoozed.status === 200 &&
  JSON.stringify(inHub(hubSnoozed, ownerLate.task.id)) === JSON.stringify({ today: false, mine: false, attention: false, overdue: 0 }), JSON.stringify([inHub(hubAwake, ownerLate.task.id), inHub(hubSnoozed, ownerLate.task.id)]));
const comment = await call(`/tasks/${bTask.task.id}/comments`, 'POST', { body: 'Owner note: ship behind a flag' });
check('owner comments attach to the task', comment.status === 200 && comment.body.entry.task_id === bTask.task.id && comment.body.entry.author === 'me');
const agentComment = await call(`/agent/tasks/${bTask.task.id}/comments`, 'POST', { body: 'Which flag name?' }, agent('claude-code'));
const thread = await call(`/agent/tasks/${bTask.task.id}`, 'GET', undefined, agent('claude-code'));
check('agents read the task thread with both sides', agentComment.status === 200 && thread.status === 200 && thread.body.thread.length === 2 && thread.body.thread[1].author === 'claude-code' && thread.body.task.subtasks.length === 1);
const update = await call(`/projects/${planPid}/entries`, 'POST', { kind: 'update', title: 'Week 44', body: 'Flag work on track', health: 'on_track' });
const updateNoHealth = await call(`/projects/${planPid}/entries`, 'POST', { kind: 'update', title: 'Week 45' });
check('status updates carry a health call', update.status === 200 && update.body.created[0].health === 'on_track' && updateNoHealth.status === 400);
const removed = await call(`/tasks/${bTask.task.id}`, 'DELETE');
check('deleting a parent returns the whole subtree for undo', removed.status === 200 && removed.body.removed.length === 2);
const restored = await call('/tasks/restore', 'POST', { tasks: removed.body.removed });
const afterRestore = (await call(`/projects/${planPid}`)).body;
check('undo restores tasks with their original ids and parent links',
  restored.body.restored.length === 2 && afterRestore.tasks.some((t) => t.id === bTask.task.id) && afterRestore.tasks.find((t) => t.id === child.task.id)?.parent_id === bTask.task.id &&
  afterRestore.entries.some((e) => e.task_id === bTask.task.id));
const restoredAgain = await call('/tasks/restore', 'POST', { tasks: removed.body.removed });
check('restoring twice is a no-op', restoredAgain.body.restored.length === 0);
const reorder = await call(`/projects/${planPid}/reorder`, 'POST', { order: [{ id: bTask.task.id }, { id: a.task.id }] });
const ordered = (await call(`/projects/${planPid}`)).body.tasks.filter((t) => [a.task.id, bTask.task.id].includes(t.id)).sort((x, y) => x.sort_order - y.sort_order).map((t) => t.title);
check('reorder writes the new sequence and answers with placements only', reorder.status === 200 && JSON.stringify(ordered) === JSON.stringify(['Bulk B', 'Bulk A']) && reorder.body.tasks.every((t) => typeof t.sort_order === 'number' && !('title' in t)));

const captured = await call('/inbox', 'POST', { title: 'Try the new build pipeline', priority: 'high', labels: ['ops'], due_date: '2026-11-20' });
const proposed = await call('/agent/inbox', 'POST', { title: 'Consider rate limiting', project_id: planPid }, agent('claude-code'));
const inboxList = await call('/inbox');
check('captures and agent proposals land in the inbox', captured.status === 200 && proposed.status === 200 && proposed.body.item.source === 'claude-code' && inboxList.body.items.length >= 2);
const badCapture = await call('/inbox', 'POST', { title: '   ' });
check('blank captures are rejected', badCapture.status === 400);
const commitsBeforeTriage = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
const triaged = await call(`/inbox/${captured.body.item.id}/triage`, 'POST', { project_id: planPid, agent: 'claude-code' });
const commitsAfterTriage = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
const inboxAfter = await call('/inbox');
check('triage turns a capture into a task in one commit and keeps its hints',
  triaged.status === 200 && triaged.body.task.priority === 'high' && triaged.body.task.due_date === '2026-11-20' && triaged.body.task.agent === 'claude-code' && triaged.body.task.labels.includes('ops') &&
  !inboxAfter.body.items.some((i) => i.id === captured.body.item.id) && commitsAfterTriage === commitsBeforeTriage + 1);
const triageMissing = await call(`/inbox/${captured.body.item.id}/triage`, 'POST', { project_id: planPid });
check('triaging twice is refused', triageMissing.status === 404);
await call(`/inbox/${proposed.body.item.id}`, 'DELETE');

const index = await call('/search');
check('search index lists projects, tasks and inbox', index.status === 200 && index.body.projects.some((p) => p.id === planPid) && index.body.tasks.some((t) => t.id === a.task.id && t.project_name === `Planning ${stamp}`));
const hubNow = await call('/projects');
check('hub carries today, done today, inbox and health', Array.isArray(hubNow.body.today) && Array.isArray(hubNow.body.doneToday) && Array.isArray(hubNow.body.inbox) && hubNow.body.projects.find((p) => p.id === planPid)?.health?.level);
const ics = await fetch(`${B}/calendar.ics`);
const icsText = await ics.text();
check('calendar feed lists due dates as all-day events', ics.headers.get('content-type')?.startsWith('text/calendar') && icsText.includes('BEGIN:VEVENT') && icsText.includes('DTSTART;VALUE=DATE:20261120'));
const digest = await fetch(`${B}/digest`);
check('digest renders the brief as Markdown', digest.ok && (await digest.text()).startsWith('# Brief for'));

await call(`/projects/${planPid}`, 'PATCH', { summary: 'after' });
const history = await call(`/history?project=${planPid}`);
check('history lists commits that touched the project, newest first', history.status === 200 && history.body.available === true && history.body.commits.length >= 3 && /after|edit summary/.test(history.body.commits[0].message));
const beforeSha = history.body.commits.find((c) => /summary|Planning/.test(c.message) && c.sha !== history.body.commits[0].sha)?.sha || history.body.commits[1].sha;
const preview = await call(`/projects/${planPid}/history/${beforeSha}`);
check('a past version can be previewed', preview.status === 200 && preview.body.project.id === planPid);
const commitsBeforeRestore = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
const restoredProject = await call(`/projects/${planPid}/history/${beforeSha}`, 'POST');
const commitsAfterRestore = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
check('restoring a version rewrites nothing and adds one commit', restoredProject.status === 200 && restoredProject.body.project.summary === 'before' && commitsAfterRestore === commitsBeforeRestore + 1 && restoredProject.body.entries.some((e) => /Restored the project/.test(e.title)));
const badSha = await call(`/projects/${planPid}/history/not-a-sha`);
check('malformed commit ids are rejected', badSha.status === 400);
await call(`/projects/${planPid}`, 'DELETE');

// ─── fixes from the review: identities, cycles, hints, threads, review passes ───
const { body: fixProject } = await call('/projects', 'POST', { name: `Fixes ${stamp}`, status: 'active', agents: [] });
const fixPid = fixProject.created[0].id;
const imported2 = await call(`/projects/${fixPid}/tasks`, 'POST', { items: [{ source_key: `inventory:${stamp}:recurring`, title: 'Imported weekly chore', recurrence: 'weekly', due_date: dayPlus(1), agent: 'claude-code' }] });
const choreId = imported2.body.created[0].id;
const choreDone = await call(`/tasks/${choreId}`, 'PATCH', { status: 'done' });
const storeStillReads = await call('/projects');
check('finishing an imported recurring task spawns a copy without the import key, and the store still reads',
  choreDone.status === 200 && choreDone.body.spawned && !choreDone.body.spawned.source_key && storeStillReads.status === 200);
check('the next occurrence is deferred until it is due, so an agent cannot pick it up again at once',
  choreDone.body.spawned.snoozed_until === dayPlus(8) && (await call(`/agent/next?project=${fixPid}`, 'GET', undefined, agent('claude-code'))).body.task === null);
const { body: top } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Top' });
const { body: mid } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Mid', parent_id: top.task.id });
await call(`/tasks/${mid.task.id}`, 'PATCH', { status: 'done' });
const cycle = await call(`/tasks/${top.task.id}`, 'PATCH', { parent_id: mid.task.id });
check('a task cannot be moved under its own finished subtask', cycle.status === 400);
const hinted = await call('/inbox', 'POST', { title: 'Water the plants', planned_for: '2026-11-03', recurrence: 'weekly', priority: 'low' });
const hintedTask = await call(`/inbox/${hinted.body.item.id}/triage`, 'POST', { project_id: fixPid });
check('plan-for and repeat hints survive capture and triage', hinted.body.item.planned_for === '2026-11-03' && hintedTask.body.task.planned_for === '2026-11-03' && hintedTask.body.task.recurrence === 'weekly');
const keyed = await call(`/projects/${fixPid}/tasks`, 'POST', { items: [{ source_key: `inventory:${stamp}:keyed`, title: 'Keyed task' }] });
const keyedId = keyed.body.created[0].id;
const keyedRemoved = await call(`/tasks/${keyedId}`, 'DELETE');
const keyedBack = await call('/tasks/restore', 'POST', { tasks: keyedRemoved.body.removed });
check('undoing a delete keeps the task\'s import identity', keyedBack.body.restored[0]?.source_key === `inventory:${stamp}:keyed`);
const reimport = await call(`/projects/${fixPid}/tasks`, 'POST', { items: [{ source_key: `inventory:${stamp}:keyed`, title: 'Keyed task again' }] });
check('so a repeated import does not duplicate it', reimport.body.created.length === 0 && reimport.body.skipped === 1);
const { body: otherProject } = await call('/projects', 'POST', { name: `Other ${stamp}`, status: 'active', agents: [] });
const { body: otherTask } = await call(`/projects/${otherProject.created[0].id}/tasks`, 'POST', { title: 'Lives elsewhere' });
const crafted = await call('/tasks/restore', 'POST', { tasks: [{ ...otherTask.task, project_id: fixPid }] });
check('a restore payload cannot plant an id that already exists in another project', crafted.status === 409);
const before = (await call(`/projects/${fixPid}`)).body.tasks.find((t) => t.id === top.task.id).updated_at;
await new Promise((r) => setTimeout(r, 20));
const { body: child2 } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Child of top', parent_id: top.task.id });
const { body: grandchild } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Grandchild', parent_id: child2.task.id });
const { body: ms } = await call(`/projects/${fixPid}/milestones`, 'POST', { title: 'Later' });
await call(`/projects/${fixPid}/reorder`, 'POST', { order: [{ id: top.task.id, milestone_id: ms.milestone.id }] });
const afterReorder = (await call(`/projects/${fixPid}`)).body.tasks;
check('reordering keeps updated_at and moves grandchildren with their root', afterReorder.find((t) => t.id === top.task.id).updated_at === before && afterReorder.find((t) => t.id === grandchild.task.id).milestone_id === ms.milestone.id);
const { body: blockedTask } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Stuck on a key', status: 'blocked', agent: 'claude-code' });
const commitsBeforeReply = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
const replied = await call(`/tasks/${blockedTask.task.id}/comments`, 'POST', { body: 'Key is in the vault', status: 'todo' });
const commitsAfterReply = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
check('reply and unblock is one commit', replied.status === 200 && replied.body.task.status === 'todo' && replied.body.entry.task_id === blockedTask.task.id && commitsAfterReply === commitsBeforeReply + 1);
const commitsBeforeReview = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
const reviewed = await call(`/projects/${fixPid}/review`, 'POST', { next_action: 'Ship the chore', update: { health: 'at_risk', body: 'Behind on the chore' } });
const commitsAfterReview = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
check('a review pass with an update is one commit', reviewed.status === 200 && reviewed.body.project.last_reviewed_at && reviewed.body.project.next_action === 'Ship the chore' && reviewed.body.entries.some((e) => e.kind === 'update' && e.health === 'at_risk') && commitsAfterReview === commitsBeforeReview + 1);
const badReview = await call(`/projects/${fixPid}/review`, 'POST', { update: { health: 'fine', body: 'x' } });
check('a review update needs a real health call', badReview.status === 400);
const commitsBeforeTemplate = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
const templated = await call('/projects', 'POST', { name: `Templated ${stamp}`, status: 'planned', template: 'research-spike' });
const templatedDetail = await call(`/projects/${templated.body.created[0].id}`);
const commitsAfterTemplate = (await (await fetch('http://localhost:4010/__stats')).json()).commits;
check('a project created from a template is one commit with its plan', templatedDetail.body.milestones.length === 1 && templatedDetail.body.tasks.length === 4 && commitsAfterTemplate === commitsBeforeTemplate + 1);
const badTemplate = await call('/projects', 'POST', { name: `Bad template ${stamp}`, template: 'nope' });
check('an unknown template creates nothing', badTemplate.body.created.length === 0 && badTemplate.body.failed[0].reason === 'no template nope');

// ─── fixes from the second review: late chores, one-commit undo, identities, agent gates, validation ───
const { body: lateChore } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Late weekly chore', recurrence: 'weekly', due_date: dayPlus(-30) });
const lateDone = await call(`/tasks/${lateChore.task.id}`, 'PATCH', { status: 'done' });
check('a recurring task finished a month late spawns its next occurrence in the coming week, never in the past',
  lateDone.status === 200 && !!lateDone.body.spawned && lateDone.body.spawned.due_date > dayPlus(0) && lateDone.body.spawned.due_date <= dayPlus(7) && lateDone.body.spawned.snoozed_until === lateDone.body.spawned.due_date);
const commitsBeforeReopen = await commitCount();
const reopened2 = await call(`/tasks/${lateChore.task.id}/reopen`, 'POST', { status: 'todo', recurrence: 'weekly', spawned_id: lateDone.body.spawned.id });
const commitsAfterReopen = await commitCount();
const afterReopen = (await call(`/projects/${fixPid}`)).body.tasks;
check('undoing a finish reopens the task, gives the rule back and removes the spawned occurrence in one commit',
  reopened2.status === 200 && reopened2.body.task.status === 'todo' && reopened2.body.task.recurrence === 'weekly' && reopened2.body.task.done_at === null && reopened2.body.removed.length === 1 &&
  !afterReopen.some((t) => t.id === lateDone.body.spawned.id) && commitsAfterReopen === commitsBeforeReopen + 1);
check('reopen refuses a closed status', (await call(`/tasks/${lateChore.task.id}/reopen`, 'POST', { status: 'done' })).status === 400);
const plantedProject = await call('/tasks/restore', 'POST', { tasks: [{ ...top.task, id: fixPid }] });
await call('/repos', 'POST', { input: `fixture-owner/fixture-repo-${stamp}` });
const trackedRepo = (await call('/repos')).body.repos.find((r) => r.repo === `fixture-repo-${stamp}`);
const plantedRepo = await call('/tasks/restore', 'POST', { tasks: [{ ...top.task, id: trackedRepo?.id }] });
check('a restore payload cannot reuse a project id or a tracked repository id', plantedProject.status === 409 && !!trackedRepo && plantedRepo.status === 409);
const badStamp = await call('/tasks/restore', 'POST', { tasks: [{ ...otherTask.task, id: `${otherTask.task.id}-x`, project_id: fixPid, done_at: 'yesterday' }] });
check('a restore payload with a malformed timestamp is rejected', badStamp.status === 400);
const { body: gated } = await call('/projects', 'POST', { name: `Gated ${stamp}`, status: 'active', agents: ['other-agent'] });
const gatedPid = gated.created[0].id;
const { body: gatedTask } = await call(`/projects/${gatedPid}/tasks`, 'POST', { title: 'Gated task' });
const gatedComment = await call(`/agent/tasks/${gatedTask.task.id}/comments`, 'POST', { body: 'Can I help?' }, agent('claude-code'));
const allowedComment = await call(`/agent/tasks/${gatedTask.task.id}/comments`, 'POST', { body: 'On it' }, agent('other-agent'));
check('agent comments are checked against the project like every other agent write', gatedComment.status === 409 && allowedComment.status === 200 && allowedComment.body.entry.author === 'other-agent');
await call(`/projects/${gatedPid}`, 'PATCH', { status: 'paused' });
check('agent comments are refused on a paused project', (await call(`/agent/tasks/${gatedTask.task.id}/comments`, 'POST', { body: 'Still here' }, agent('other-agent'))).status === 409);
const rootSelfAssign = await call(`/agent/projects/${fixPid}/tasks`, 'POST', { title: 'Unapproved follow-up', assign_self: true }, agent('claude-code'));
check('an agent cannot create self-assigned top-level work', rootSelfAssign.status === 409);
const { body: splitParent } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Assigned work to split', agent: 'claude-code' });
const unclaimedChild = await call(`/agent/projects/${fixPid}/tasks`, 'POST', { title: 'Premature child', parent_id: splitParent.task.id, assign_self: true }, agent('claude-code'));
check('subtask self-assignment requires a claimed parent', unclaimedChild.status === 409);
await call(`/agent/tasks/${splitParent.task.id}/claim`, 'POST', undefined, agent('claude-code'));
const wrongAgentChild = await call(`/agent/projects/${fixPid}/tasks`, 'POST', { title: 'Not mine', parent_id: splitParent.task.id, assign_self: true }, agent('other-agent'));
check('subtask self-assignment cannot use another agent parent', wrongAgentChild.status === 409);
const agentTask = await call(`/agent/projects/${fixPid}/tasks`, 'POST', { title: 'Agent subtask', parent_id: splitParent.task.id, estimate: 3, labels: ['ops', '#ops'], due_date: dayPlus(3), assign_self: true }, agent('claude-code'));
check('agents set estimate, labels and due date on the tasks they add',
  agentTask.status === 200 && agentTask.body.task.estimate === 3 && JSON.stringify(agentTask.body.task.labels) === JSON.stringify(['ops']) && agentTask.body.task.due_date === dayPlus(3) && agentTask.body.task.agent === 'claude-code');
check('an assigned child can be claimed and finished before its parent',
  (await call(`/agent/tasks/${agentTask.body.task.id}/claim`, 'POST', undefined, agent('claude-code'))).status === 200 &&
  (await call(`/agent/tasks/${agentTask.body.task.id}`, 'PATCH', { status: 'done', note: 'Child checks passed' }, agent('claude-code'))).status === 200 &&
  (await call(`/agent/tasks/${splitParent.task.id}`, 'PATCH', { status: 'done', note: 'Parent checks passed' }, agent('claude-code'))).status === 200);
check('agent task fields are validated', (await call(`/agent/projects/${fixPid}/tasks`, 'POST', { title: 'Bad', estimate: -1 }, agent('claude-code'))).status === 400);
const { body: msB } = await call(`/projects/${fixPid}/milestones`, 'POST', { title: 'Cascade' });
const { body: parentT } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Parent to move' });
const { body: childT } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Child that follows', parent_id: parentT.task.id });
await call(`/tasks/${parentT.task.id}`, 'PATCH', { milestone_id: msB.milestone.id });
const cascaded = (await call(`/projects/${fixPid}`)).body.tasks.find((t) => t.id === childT.task.id);
check('moving a task to a milestone moves its subtasks with it', cascaded?.milestone_id === msB.milestone.id);
const badKind = await call(`/projects/${fixPid}/entries`, 'POST', { kind: 'rumor', title: 'x' });
const badDecision = await call(`/projects/${fixPid}/entries`, 'POST', { kind: 'decision', title: 'x', decision_status: 'maybe' });
const badEntryDate = await call(`/projects/${fixPid}/entries`, 'POST', { kind: 'note', title: 'x', entry_date: 'yesterday' });
check('entry kind, decision status and date are validated', badKind.status === 400 && badDecision.status === 400 && badEntryDate.status === 400);
const { body: noteEntry } = await call(`/projects/${fixPid}/entries`, 'POST', { kind: 'note', title: 'Plain note', body: 'b' });
const badEdit = await call(`/entries/${noteEntry.created[0].id}`, 'PATCH', { kind: 'update' });
const badEditTitle = await call(`/entries/${noteEntry.created[0].id}`, 'PATCH', { title: '  ' });
check('editing an entry is validated like creating one', badEdit.status === 400 && badEditTitle.status === 400);
const badTarget = await call(`/projects/${fixPid}`, 'PATCH', { target_date: 'next week' });
const badReviewed = await call(`/projects/${fixPid}`, 'PATCH', { last_reviewed_at: 'yesterday' });
const badPriority = await call(`/projects/${fixPid}`, 'PATCH', { priority: 'urgent' });
check('project dates, review stamps and priority are validated', badTarget.status === 400 && badReviewed.status === 400 && badPriority.status === 400);
const ownerTomorrow = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Owner step due today, moved on', agent: 'me', due_date: dayPlus(0), planned_for: dayPlus(1) });
check('a task planned for tomorrow is off today even when it is due today', ownerTomorrow.status === 200 && !(await call('/projects')).body.today.some((t) => t.id === ownerTomorrow.body.task.id));
// ─── third round: anchors, reopen identity, real dates, commit messages ───
const { body: monthly } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Monthly chore', recurrence: 'monthly', due_date: dayPlus(-45) });
const monthlyDone = await call(`/tasks/${monthly.task.id}`, 'PATCH', { status: 'done' });
check('a spawned occurrence records what spawned it and the day of the month it aims for',
  monthlyDone.body.spawned?.spawned_from === monthly.task.id && monthlyDone.body.spawned.recurrence_day === Number(dayPlus(-45).slice(8, 10)) && monthlyDone.body.spawned.due_date > dayPlus(0));
const { body: otherChore } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Other daily chore', recurrence: 'daily' });
const wrongReopen = await call(`/tasks/${monthly.task.id}/reopen`, 'POST', { status: 'todo', recurrence: 'monthly', spawned_id: otherChore.task.id });
const otherStill = (await call(`/projects/${fixPid}`)).body.tasks.some((t) => t.id === otherChore.task.id);
check('reopen refuses a spawned_id this task did not spawn, and deletes nothing', wrongReopen.status === 400 && otherStill);
await call(`/tasks/${monthlyDone.body.spawned.id}`, 'DELETE');
const goneReopen = await call(`/tasks/${monthly.task.id}/reopen`, 'POST', { status: 'todo', recurrence: 'monthly', spawned_id: monthlyDone.body.spawned.id });
check('reopen gives the rule back when the spawned occurrence is already gone', goneReopen.status === 200 && goneReopen.body.task.recurrence === 'monthly' && goneReopen.body.removed.length === 0);
const badMonth = await call(`/tasks/${monthly.task.id}`, 'PATCH', { due_date: '2026-13-01' });
const badDay = await call(`/tasks/${monthly.task.id}`, 'PATCH', { planned_for: '2026-02-30' });
const badMsDate = await call(`/projects/${fixPid}/milestones`, 'POST', { title: 'Bad date', target_date: '2026-02-30' });
const badLinks = await call(`/projects/${fixPid}`, 'PATCH', { links: {} });
const badOwner = await call(`/projects/${fixPid}`, 'PATCH', { owner: 42 });
check('impossible dates, malformed links and a numeric owner are refused', badMonth.status === 400 && badDay.status === 400 && badMsDate.status === 400 && badLinks.status === 400 && badOwner.status === 400);
const fakeLog = (await (await fetch('http://localhost:4010/__stats')).json()).log;
check('a reply that changes status says so in the commit message', fakeLog.some((m) => /reply and set todo on Stuck on a key/.test(m)));
check('a weekly occurrence carries no month anchor', lateDone.body.spawned.recurrence_day === null);
const { body: m2 } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Monthly chain', recurrence: 'monthly', due_date: dayPlus(-40) });
const occ = (await call(`/tasks/${m2.task.id}`, 'PATCH', { status: 'done' })).body.spawned;
const grand = (await call(`/tasks/${occ.id}`, 'PATCH', { status: 'done' })).body.spawned;
const chainReopen = await call(`/tasks/${m2.task.id}/reopen`, 'POST', { status: 'todo', recurrence: 'monthly', spawned_id: occ.id });
const grandNow = (await call(`/projects/${fixPid}`)).body.tasks.find((t) => t.id === grand.id);
check('undoing the first finish after its occurrence was finished too leaves the rule with the live chain',
  chainReopen.status === 200 && chainReopen.body.task.recurrence === null && chainReopen.body.removed.length === 0 && grandNow?.recurrence === 'monthly');
const occBack = await call(`/tasks/${occ.id}/reopen`, 'POST', { status: 'todo', recurrence: 'monthly', spawned_id: grand.id });
check('undoing a finish keeps the month anchor on the reopened occurrence',
  occBack.status === 200 && occBack.body.removed.length === 1 && occBack.body.task.recurrence === 'monthly' && occ.recurrence_day === Number(dayPlus(-40).slice(8, 10)) && occBack.body.task.recurrence_day === occ.recurrence_day);
const { body: plainT } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Finish and repeat at once', due_date: dayPlus(1) });
const finishWithRule = await call(`/tasks/${plainT.task.id}`, 'PATCH', { status: 'done', recurrence: 'monthly' });
const { body: weeklyT } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Weekly turned monthly', recurrence: 'weekly', due_date: dayPlus(1) });
const finishRuleChange = await call(`/tasks/${weeklyT.task.id}`, 'PATCH', { status: 'done', recurrence: 'monthly' });
const { body: stopT } = await call(`/projects/${fixPid}/tasks`, 'POST', { title: 'Monthly, stopped', recurrence: 'monthly', due_date: dayPlus(1) });
const finishRuleOff = await call(`/tasks/${stopT.task.id}`, 'PATCH', { status: 'done', recurrence: null });
check('a finish uses the rule set in the same patch, and the finished copy keeps none',
  finishWithRule.body.spawned?.recurrence === 'monthly' && finishWithRule.body.task.recurrence === null &&
  finishRuleChange.body.spawned?.recurrence === 'monthly' && finishRuleChange.body.task.recurrence === null &&
  finishRuleOff.status === 200 && finishRuleOff.body.spawned === null && finishRuleOff.body.task.recurrence === null,
  JSON.stringify([finishWithRule.body.spawned?.recurrence, finishRuleChange.body.spawned?.recurrence, finishRuleOff.body.spawned]));
const occRemoved = await call(`/tasks/${occ.id}`, 'DELETE');
const occRestored = await call('/tasks/restore', 'POST', { tasks: occRemoved.body.removed });
check('undoing a delete keeps an occurrence\'s anchor and origin', occRestored.body.restored[0]?.recurrence_day === occ.recurrence_day && occRestored.body.restored[0]?.spawned_from === m2.task.id);
await call(`/repos/${trackedRepo?.id}`, 'DELETE');
await call(`/projects/${gatedPid}`, 'DELETE');
await call(`/projects/${templated.body.created[0].id}`, 'DELETE');
await call(`/projects/${otherProject.created[0].id}`, 'DELETE');
await call(`/projects/${fixPid}`, 'DELETE');

// ── approvals and the daily run ──
const { body: apMade } = await call('/projects', 'POST', { name: `Approvals ${stamp}`, status: 'active', agents: [] });
const apPid = apMade.created[0].id;
const { body: apOpen } = await call(`/projects/${apPid}/tasks`, 'POST', { title: 'Unassigned work', acceptance: 'it works' });
const { body: apBuilt } = await call(`/projects/${apPid}/tasks`, 'POST', { title: 'Agent work', agent: 'claude-code' });
const apSweep = await fetch(`${B}/agent/sweep`, { headers: agent('claude-code') }).then((r) => r.text());
check('the daily run lists assigned work to build and unassigned work to offer',
  /## 2\. Build what is assigned to you[\s\S]*Agent work[\s\S]*## 3\./.test(apSweep) && /## 3\. Offer[\s\S]*Unassigned work[\s\S]*## 4\./.test(apSweep));
const apNextAssigned = await call(`/agent/next?project=${apPid}&assigned=1`, 'GET', undefined, agent('claude-code'));
const apNextOther = await call(`/agent/next?project=${apPid}&assigned=1`, 'GET', undefined, agent('codex'));
check('assigned=1 returns only work assigned to the caller', apNextAssigned.body.task?.id === apBuilt.task.id && apNextOther.body.task === null, JSON.stringify([apNextAssigned.status, apNextAssigned.body.task?.title, apNextOther.body.task?.title]));
const approvalsHtml = await fetch(`${B.replace(/\/api$/, '')}/approvals`).then((r) => r.text());
check('API configuration never implies a verified schedule or successful run',
  approvalsHtml.includes('Agent API configured') && approvalsHtml.includes('Schedule: not verified.') && approvalsHtml.includes('Last successful run: not verified.') && !approvalsHtml.includes('A scheduled agent reads'));
const apOffered = await call(`/agent/tasks/${apOpen.task.id}/offer`, 'POST', { note: 'Small change, I can test it' }, agent('claude-code'));
const offeredAgain = await call(`/agent/tasks/${apOpen.task.id}/offer`, 'POST', { note: 'me too' }, agent('codex'));
check('an agent can offer to take an unassigned task, once', apOffered.status === 200 && apOffered.body.task.offer.agent === 'claude-code' && offeredAgain.status === 409);
check('an agent cannot offer for assigned work', (await call(`/agent/tasks/${apBuilt.task.id}/offer`, 'POST', { note: 'x' }, agent('codex'))).status === 409);
await call(`/agent/tasks/${apBuilt.task.id}/claim`, 'POST', undefined, agent('claude-code'));
await call(`/agent/tasks/${apBuilt.task.id}`, 'PATCH', { status: 'done', note: 'Shipped in https://github.com/o/r/pull/9' }, agent('claude-code'));
const apProposal = await call('/agent/inbox', 'POST', { title: 'Add a retry to the sync job', project_id: apPid, estimate: 2 }, agent('claude-code'));
const apLoose = await call('/agent/inbox', 'POST', { title: 'Loose idea without a project' }, agent('claude-code'));
const { body: apDecision } = await call(`/agent/projects/${apPid}/entries`, 'POST', { kind: 'decision', title: 'Retry three times', task_id: apBuilt.task.id }, agent('claude-code'));
const apQueue = (await call('/approvals')).body.items;
const mineKeys = [`proposal:${apProposal.body.item.id}`, `offer:${apOpen.task.id}`, `decision:${apDecision.created[0].id}`, `finished:${apBuilt.task.id}`];
check('approvals collect proposals, offers, decisions and finished work',
  mineKeys.every((k) => apQueue.some((i) => i.key === k)) && apQueue.find((i) => i.key === `finished:${apBuilt.task.id}`).link === 'https://github.com/o/r/pull/9' &&
  apQueue.find((i) => i.key === `proposal:${apLoose.body.item.id}`)?.needs_project === true);
const commitsBeforeApprovals = await commitCount();
const apOps = apQueue.filter((i) => mineKeys.includes(i.key)).map((i) => ({ kind: i.kind, id: i.id, action: 'approve' }));
const apBulk = await call('/approvals', 'POST', { items: [...apOps, { kind: 'proposal', id: apLoose.body.item.id, action: 'approve' }, { kind: 'offer', id: 'missing', action: 'approve' }] });
check('bulk approval applies every valid item in one commit and reports the rest',
  apBulk.status === 200 && apBulk.body.results.filter((r) => r.ok).length === 4 && apBulk.body.results.filter((r) => !r.ok).length === 2 && (await commitCount()) === commitsBeforeApprovals + 1);
const apAfter = (await call(`/projects/${apPid}`)).body;
const fromProposal = apAfter.tasks.find((t) => t.title === 'Add a retry to the sync job');
check('approved items take effect: offer assigned, proposal handed to its agent, decision accepted, work signed off',
  apAfter.tasks.find((t) => t.id === apOpen.task.id).agent === 'claude-code' && fromProposal?.agent === 'claude-code' && fromProposal?.estimate === 2 &&
  apAfter.entries.find((e) => e.id === apDecision.created[0].id).decision_status === 'accepted' && !!apAfter.tasks.find((t) => t.id === apBuilt.task.id).approved_at);
const commitsBeforeUndo = await commitCount();
const apUndoResult = await call('/approvals/undo', 'POST', { undo: apBulk.body.undo });
const apUndone = (await call(`/projects/${apPid}`)).body;
check('undo puts every approval back including a decision linked to finished work',
  apUndoResult.body.restored === 4 && apUndoResult.body.skipped.length === 0 && (await commitCount()) === commitsBeforeUndo + 1 && !apUndone.tasks.some((t) => t.title === 'Add a retry to the sync job') && apUndone.tasks.find((t) => t.id === apOpen.task.id).agent === null &&
  apUndone.tasks.find((t) => t.id === apOpen.task.id).offer?.agent === 'claude-code' && apUndone.entries.find((e) => e.id === apDecision.created[0].id).decision_status === 'proposed' &&
  apUndone.tasks.find((t) => t.id === apBuilt.task.id).approved_at === null && (await call('/inbox')).body.items.some((i) => i.id === apProposal.body.item.id));
// Reversals within one batch must not invalidate another item's guard.
for (const action of ['approve', 'reject']) {
  for (const reverse of [false, true]) {
    const ops = [
      { kind: 'decision', id: apDecision.created[0].id, action },
      { kind: 'finished', id: apBuilt.task.id, action, note: 'Review batch test' },
    ];
    if (reverse) ops.reverse();
    const batch = await call('/approvals', 'POST', { items: ops });
    const undo = await call('/approvals/undo', 'POST', { undo: batch.body.undo });
    const state = (await call(`/projects/${apPid}`)).body;
    const task = state.tasks.find((t) => t.id === apBuilt.task.id);
    check(`linked decision and finished-work ${action} undo together (${reverse ? 'task first' : 'decision first'})`,
      batch.body.results.every((r) => r.ok) && undo.body.restored === 2 && undo.body.skipped.length === 0 &&
      task.status === 'done' && task.approved_at === null &&
      state.entries.find((e) => e.id === apDecision.created[0].id).decision_status === 'proposed' &&
      !state.entries.some((e) => e.body === 'Review batch test'));
  }
}
// Genuine changes before undo still block affected items, even in a mixed batch.
const changedBatch = await call('/approvals', 'POST', { items: [
  { kind: 'decision', id: apDecision.created[0].id, action: 'approve' },
  { kind: 'finished', id: apBuilt.task.id, action: 'approve' },
] });
await call(`/tasks/${apBuilt.task.id}`, 'PATCH', { notes: 'Keep the latest owner edit' });
const changedBatchUndo = await call('/approvals/undo', 'POST', { undo: changedBatch.body.undo });
const changedBatchState = (await call(`/projects/${apPid}`)).body;
check('mixed undo preserves later task edits while restoring an unchanged decision',
  changedBatchUndo.body.restored === 1 && changedBatchUndo.body.skipped.length === 1 &&
  changedBatchState.tasks.find((t) => t.id === apBuilt.task.id).notes === 'Keep the latest owner edit' &&
  !!changedBatchState.tasks.find((t) => t.id === apBuilt.task.id).approved_at &&
  changedBatchState.entries.find((e) => e.id === apDecision.created[0].id).decision_status === 'proposed');
await call(`/tasks/${apBuilt.task.id}/reopen`, 'POST', { status: 'todo' });
await call(`/tasks/${apBuilt.task.id}`, 'PATCH', { status: 'done' });
const duplicateBatch = await call('/approvals', 'POST', { items: [{ kind: 'decision', id: apDecision.created[0].id, action: 'approve' }] });
const duplicateUndo = await call('/approvals/undo', 'POST', { undo: [...duplicateBatch.body.undo, ...duplicateBatch.body.undo] });
check('a repeated item in one undo batch restores at most once', duplicateUndo.body.restored === 1 && duplicateUndo.body.skipped.length === 1);
const apSentBack = await call('/approvals', 'POST', { items: [{ kind: 'finished', id: apBuilt.task.id, action: 'reject', note: 'Tests fail on Node 22' }, { kind: 'offer', id: apOpen.task.id, action: 'reject' }] });
const sweepAfter = await fetch(`${B}/agent/sweep`, { headers: agent('claude-code') }).then((r) => r.text());
const declinedAgain = await call(`/agent/tasks/${apOpen.task.id}/offer`, 'POST', { note: 'please' }, agent('claude-code'));
check('sent-back work returns to its agent with the note, and a declined offer is final',
  apSentBack.body.results.every((r) => r.ok) && (await call(`/agent/tasks/${apOpen.task.id}/claim`, 'POST', undefined, agent('claude-code'))).status === 409 && /Agent work · .* sent back, read the thread first/.test(sweepAfter) && declinedAgain.status === 409 &&
  (await call(`/projects/${apPid}`)).body.entries.some((e) => e.task_id === apBuilt.task.id && e.title === 'Sent back: Tests fail on Node 22'));
const apDigest = await fetch(`${B}/agent/digest`, { headers: agent('claude-code') }).then((r) => r.text());
check('the digest counts approvals waiting', /## Waiting for your approval \(\d+\)/.test(apDigest));
await call('/approvals', 'POST', { items: [{ kind: 'proposal', id: apProposal.body.item.id, action: 'reject' }, { kind: 'proposal', id: apLoose.body.item.id, action: 'reject' }] });
// A sign-off applies to one completion, including when the owner reopens it.
await call(`/tasks/${apBuilt.task.id}`, 'PATCH', { status: 'done' });
await call('/approvals', 'POST', { items: [{ kind: 'finished', id: apBuilt.task.id, action: 'approve' }] });
await call(`/tasks/${apBuilt.task.id}/reopen`, 'POST', { status: 'todo' });
await call(`/agent/tasks/${apBuilt.task.id}/claim`, 'POST', undefined, agent('claude-code'));
await call(`/agent/tasks/${apBuilt.task.id}`, 'PATCH', { status: 'done', note: 'Revised and checked again' }, agent('claude-code'));
check('reopened signed-off work requires a fresh approval after completion',
  (await call('/approvals')).body.items.some((i) => i.key === `finished:${apBuilt.task.id}`));

const guardedProposal = await call('/agent/inbox', 'POST', { title: 'Preserve subsequent planning', project_id: apPid }, agent('claude-code'));
const guardedApproval = await call('/approvals', 'POST', { items: [{ kind: 'proposal', id: guardedProposal.body.item.id, action: 'approve' }] });
const guardedId = guardedApproval.body.results[0].task_id;
await call(`/tasks/${guardedId}`, 'PATCH', { notes: 'Owner added requirements' });
const guardedChild = await call(`/projects/${apPid}/tasks`, 'POST', { title: 'New child', parent_id: guardedId });
const guardedDependent = await call(`/projects/${apPid}/tasks`, 'POST', { title: 'Dependent task', depends_on: [guardedId] });
const guardedUndo = await call('/approvals/undo', 'POST', { undo: guardedApproval.body.undo });
const guardedState = (await call(`/projects/${apPid}`)).body;
check('proposal undo preserves edited tasks, children and later dependency links',
  guardedUndo.status === 200 && guardedUndo.body.restored === 0 && guardedUndo.body.skipped.length === 1 &&
  guardedState.tasks.find((t) => t.id === guardedId)?.notes === 'Owner added requirements' &&
  guardedState.tasks.find((t) => t.id === guardedChild.body.task.id)?.parent_id === guardedId &&
  guardedState.tasks.find((t) => t.id === guardedDependent.body.task.id)?.depends_on.includes(guardedId));

const guardedBack = await call('/approvals', 'POST', { items: [{ kind: 'finished', id: apBuilt.task.id, action: 'reject', note: 'One more fix' }] });
await call(`/tasks/${apBuilt.task.id}`, 'PATCH', { notes: 'New acceptance criteria' });
const guardedBackUndo = await call('/approvals/undo', 'POST', { undo: guardedBack.body.undo });
check('send-back undo does not mark subsequently edited work done',
  guardedBackUndo.body.restored === 0 && (await call(`/projects/${apPid}`)).body.tasks.find((t) => t.id === apBuilt.task.id).status === 'todo');

const guardedOfferTask = await call(`/projects/${apPid}/tasks`, 'POST', { title: 'Offer concurrency' });
await call(`/agent/tasks/${guardedOfferTask.body.task.id}/offer`, 'POST', { note: 'I can test this' }, agent('claude-code'));
const guardedDecline = await call('/approvals', 'POST', { items: [{ kind: 'offer', id: guardedOfferTask.body.task.id, action: 'reject' }] });
await call(`/tasks/${guardedOfferTask.body.task.id}`, 'PATCH', { agent: 'codex' });
const guardedDeclineUndo = await call('/approvals/undo', 'POST', { undo: guardedDecline.body.undo });
check('declined-offer undo does not restore an obsolete offer after reassignment', guardedDeclineUndo.body.restored === 0 && guardedDeclineUndo.body.skipped.length === 1);

const freshApproval = await call('/approvals', 'POST', { items: [{ kind: 'decision', id: apDecision.created[0].id, action: 'approve' }] });
const freshUndo = await call('/approvals/undo', 'POST', { undo: freshApproval.body.undo });
const repeatedUndo = await call('/approvals/undo', 'POST', { undo: freshApproval.body.undo });
check('unchanged undo succeeds once and replay does not overwrite later state', freshUndo.body.restored === 1 && repeatedUndo.body.restored === 0);
const legacyUndo = await call('/approvals/undo', 'POST', { undo: [{ kind: 'finished', task_id: apBuilt.task.id, approved: false, done_at: null, entry_id: null }] });
check('unversioned undo payloads cannot overwrite current records', legacyUndo.body.restored === 0 && legacyUndo.body.skipped.length === 1);

await call(`/projects/${apPid}`, 'DELETE');

// ── messages ──
const msgFirst = await call('/messages', 'POST', { subject: `Focus ${stamp}`, body: 'Work on kiwipop first this week.' });
check('the owner starts a thread', msgFirst.status === 200 && msgFirst.body.message.thread_id === msgFirst.body.message.id && msgFirst.body.message.author === 'me');
check('the owner cannot send a run report', (await call('/messages', 'POST', { body: 'x', kind: 'report' })).status === 400);
const waiting = await call('/agent/messages', 'GET', undefined, agent('claude-code'));
check('the agent sees threads waiting for its reply', waiting.status === 200 && waiting.body.threads.some((t) => t.id === msgFirst.body.message.id && t.awaiting_agent));
const sweepWithMessage = await fetch(`${B}/agent/sweep`, { headers: agent('claude-code') }).then((r) => r.text());
check('the daily checklist puts owner messages first', new RegExp(`## 0\\. Messages from the owner \\(\\d+\\)[\\s\\S]*Focus ${stamp}`).test(sweepWithMessage));
const agentReply = await call('/agent/messages', 'POST', { thread_id: msgFirst.body.message.id, body: 'Understood. Kiwipop first.' }, agent('claude-code'));
const report = await call('/agent/messages', 'POST', { kind: 'report', subject: `Daily run ${stamp}`, body: 'Finished 2 tasks.' }, agent('claude-code'));
check('an agent cannot write as the owner', (await call('/agent/messages', 'POST', { body: 'x', agent: 'me' }, { ...agent('claude-code'), 'x-agent': 'me' })).status === 400);
const threadsNow = (await call('/messages')).body.threads;
const focus = threadsNow.find((t) => t.id === msgFirst.body.message.id);
check('a reply lands in the thread, marks the owner message read, and no longer waits on the agent',
  agentReply.status === 200 && focus.messages.length === 2 && !!focus.messages[0].read_at && !focus.awaiting_agent && focus.unread === 1);
check('a run report is its own unread thread', report.status === 200 && threadsNow.find((t) => t.id === report.body.message.id)?.kind === 'report');
const hubUnread = (await call('/projects')).body.messages;
await call(`/messages/${msgFirst.body.message.id}/read`, 'POST');
const afterRead = (await call('/messages')).body.threads.find((t) => t.id === msgFirst.body.message.id);
check('opening a thread marks it read and the overview counts unread', typeof hubUnread === 'number' && hubUnread >= 2 && afterRead.unread === 0);
check('replying to a missing thread is refused', (await call('/messages', 'POST', { body: 'x', thread_id: 'nope' })).status === 404);

// One request through claim, submission, review, delivery evidence, and reopening.
const flowProject = await call('/projects', 'POST', { name: `Firefly flow ${stamp}`, status: 'active' });
const flowPid = flowProject.body.created[0].id;
const flowCreate = await call(`/projects/${flowPid}/tasks`, 'POST', { title: 'Show an offline notice', agent: 'claude-code', requires_owner_action: true });
let flowTask = flowCreate.body.task;
check('owner gate blocks assigned agent claim', (await call(`/agent/tasks/${flowTask.id}/claim`, 'POST', {}, agent('claude-code'))).status === 409);
check('owner gate excludes assigned next task', !(await call(`/agent/next?project=${flowPid}`, 'GET', undefined, agent('claude-code'))).body.task);
await call(`/tasks/${flowTask.id}`, 'PATCH', { requires_owner_action: false });
check('clearing owner gate enables assigned claim', (await call(`/agent/tasks/${flowTask.id}/claim`, 'POST', {}, agent('claude-code'))).status === 200);
flowTask = (await call(`/agent/tasks/${flowTask.id}`, 'PATCH', { status:'done',note:'Checks pass. PR https://github.com/example/firefly/pull/1' }, agent('claude-code'))).body.task;
check('submission does not imply delivery', !flowTask.delivery && !flowTask.approved_at);
check('delivery requires review', (await call(`/tasks/${flowTask.id}/delivery`, 'POST', {stage:'merged',url:'https://github.com/example/firefly/pull/1',note:'Merged',expected_updated_at:flowTask.updated_at})).status===409);
await call('/approvals','POST',{items:[{kind:'finished',id:flowTask.id,action:'approve'}]});
flowTask=(await call(`/projects/${flowPid}`)).body.tasks.find(t=>t.id===flowTask.id);
check('review alone does not imply delivery', !!flowTask.approved_at && !flowTask.delivery);
check('delivery cannot skip merge', (await call(`/tasks/${flowTask.id}/delivery`,'POST',{stage:'verified',url:'https://firefly.example',note:'Checked',expected_updated_at:flowTask.updated_at})).status===409);
check('unsafe delivery URL is rejected', (await call(`/tasks/${flowTask.id}/delivery`,'POST',{stage:'merged',url:'javascript:alert(1)',note:'Checked',expected_updated_at:flowTask.updated_at})).status===400);
for (const stage of ['merged','deployed','verified']) {
 const result=await call(`/tasks/${flowTask.id}/delivery`,'POST',{stage,url:'https://firefly.example/evidence',note:`Confirmed ${stage} for the expected commit`,expected_updated_at:flowTask.updated_at});
 check(`delivery ${stage} persists evidence`,result.status===200 && result.body.task?.delivery?.stage===stage);
 flowTask=result.body.task;
}
check('stale delivery writes are rejected', (await call(`/tasks/${flowTask.id}/delivery`,'POST',{stage:'verified',url:'https://firefly.example',note:'stale',expected_updated_at:'old'})).status===409);
const flowReopened=await call(`/tasks/${flowTask.id}`,'PATCH',{status:'todo'});
check('reopening clears old approval and delivery evidence', !flowReopened.body.task.delivery && !flowReopened.body.task.approved_at);
const home=await (await fetch(B.replace(/\/api$/,'')+'/')).text();
check('daily home renders actionable and verified-result sections',home.includes('Needs you') && home.includes('Verified results') && home.includes('What do you want done?'));

// ── billing ──
const { body: clientMade } = await call('/projects', 'POST', { name: `Client ${stamp}`, status: 'active', repo: 'acme/client-app', agents: [] });
const clientPid = clientMade.created[0].id;
const madeClient = await call('/billing/clients', 'POST', { project_id: clientPid, rate: 80, client_name: 'Acme', client_email: 'billing@acme.example', since: '2026-01-01' });
check('a project joins client work at its own rate', madeClient.status === 200 && madeClient.body.client.rate === 80);
check('a client email must look like one', (await call('/billing/clients', 'POST', { project_id: clientPid, client_email: 'nope' })).status === 400);
const synced = await call('/billing/sync', 'POST', {});
const billing1 = (await call('/billing')).body;
const mine = billing1.work.filter((w) => w.project_id === clientPid);
const person = mine.find((w) => w.pr_number === 7), bot = mine.find((w) => w.pr_number === 8);
check('sync records merged pull requests since the start date only', synced.status === 200 && mine.length === 2 && !mine.some((w) => w.pr_number === 6 || w.pr_number === 9), JSON.stringify(synced.body));
check('lock files do not count and the estimate follows the counted lines', person?.counts.skipped.files === 1 && person?.estimate_hours === 3.75 && person?.rate === 80, JSON.stringify(person));
check('a bot pull request is listed but excluded', bot?.status === 'excluded');
const { body: bareMade } = await call('/projects', 'POST', { name: `Bare repo ${stamp}`, status: 'active', repo: 'client-app', agents: [] });
await call('/billing/clients', 'POST', { project_id: bareMade.created[0].id, rate: 80 });
const bareSync = await call('/billing/sync', 'POST', {});
check('a bare repo name reads from the dashboard owner', !bareSync.body.errors.some((e) => /not owner\/name/.test(e.error)), JSON.stringify(bareSync.body.errors));
await call('/billing/clients', 'DELETE', { project_id: bareMade.created[0].id });
const resync = await call('/billing/sync', 'POST', {});
const { body: timeMade } = await call('/projects', 'POST', { name: `Time client ${stamp}`, status: 'active', repo: 'acme/client-app', agents: [] });
check('a client billed by time can be set', (await call('/billing/clients', 'POST', { project_id: timeMade.created[0].id, rate: 80, mode: 'time', since: '2026-01-01' })).body.client.mode === 'time');
await call('/billing/sync', 'POST', {});
const timeWork = (await call('/billing')).body.work.filter((w) => w.project_id === timeMade.created[0].id);
check('a client billed by time lists merged PRs but excludes them', timeWork.length === 2 && timeWork.every((w) => w.status === 'excluded'), JSON.stringify(timeWork.map((w) => [w.pr_number, w.status])));
check('an unknown billing mode is refused', (await call('/billing/clients', 'POST', { project_id: timeMade.created[0].id, mode: 'weekly' })).status === 400);
await call('/billing/clients', 'DELETE', { project_id: timeMade.created[0].id });
check('syncing again adds nothing', resync.body.added.length === 0);
await call('/billing/work', 'PATCH', { items: [{ id: person.id, hours: 3.5 }] });
const invoice = await call('/billing/documents', 'POST', { kind: 'invoice', work_ids: [person.id] });
check('an invoice totals hours at the client rate', invoice.status === 200 && invoice.body.document.total === 280 && /^INV-\d{4}-001$/.test(invoice.body.document.number), JSON.stringify(invoice.body));
check('invoiced work cannot be invoiced twice', (await call('/billing/documents', 'POST', { kind: 'invoice', work_ids: [person.id] })).status === 409);
const draftDocId = invoice.body.document.id;
await call('/billing/work', 'PATCH', { items: [{ id: person.id, hours: 4 }] });
check('editing work on a draft invoice updates the draft', (await call('/billing')).body.documents.find((d) => d.id === draftDocId).total === 320);
check('a draft keeps at least one line', (await call(`/billing/documents/${draftDocId}`, 'PATCH', { remove_work_ids: [person.id] })).status === 400);
await call(`/billing/documents/${draftDocId}`, 'PATCH', { status: 'sent' });
check('work on a sent invoice is frozen', (await call('/billing/work', 'PATCH', { items: [{ id: person.id, hours: 9 }] })).status === 409);
check('a sent invoice cannot change its lines', (await call(`/billing/documents/${draftDocId}`, 'PATCH', { issued_on: '2026-01-02' })).status === 409);
check('a sent draft cannot be deleted', (await call(`/billing/documents/${draftDocId}`, 'DELETE')).status === 409);
const backToDraft = await call(`/billing/documents/${draftDocId}`, 'PATCH', { status: 'draft' });
check('a sent invoice can go back to draft', backToDraft.body.document?.status === 'draft' && backToDraft.body.document.sent_at === null, JSON.stringify(backToDraft.body));
await call('/billing/work', 'PATCH', { items: [{ id: person.id, hours: 3.5 }] });
const dated = await call(`/billing/documents/${draftDocId}`, 'PATCH', { issued_on: '2026-03-01', due_on: '2026-03-15', notes: 'Thanks.' });
check('a draft takes new dates and notes', dated.body.document?.issued_on === '2026-03-01' && dated.body.document.due_on === '2026-03-15' && dated.body.document.total === 280, JSON.stringify(dated.body));
await call('/billing/clients', 'POST', { project_id: clientPid, client_email: 'ap@acme.example' });
check('a new client email reaches an open invoice', (await call('/billing')).body.documents.find((d) => d.id === draftDocId).client_email === 'ap@acme.example');
await call(`/billing/documents/${draftDocId}`, 'PATCH', { status: 'paid' });
const unpaid = await call(`/billing/documents/${draftDocId}`, 'PATCH', { status: 'sent' });
check('a paid invoice can be marked unpaid', unpaid.body.document?.status === 'sent' && unpaid.body.document.paid_at === null);
const sheet = await (await fetch(B.replace(/\/api$/, '') + `/billing/${invoice.body.document.id}`)).text();
check('the invoice page renders the number and total', sheet.includes(invoice.body.document.number) && sheet.includes('$280.00'));
const voided = await call(`/billing/documents/${invoice.body.document.id}`, 'PATCH', { status: 'void' });
const afterVoid = (await call('/billing')).body.work.find((w) => w.id === person.id);
check('voiding an invoice returns its work to unbilled', voided.body.document.status === 'void' && afterVoid.status === 'unbilled' && !afterVoid.invoice_id);
await call('/billing/clients', 'POST', { project_id: clientPid, rate: 95 });
check('a new rate applies to work not yet invoiced', (await call('/billing')).body.work.find((w) => w.id === person.id).rate === 95);
const manual = await call('/billing/work', 'POST', { project_id: clientPid, title: 'Scoping call with the client', hours: 0.5, date: '2026-03-10' });
check('time can be added by hand at the client rate', manual.status === 200 && manual.body.work.hours === 0.5 && manual.body.work.rate === 95 && manual.body.work.status === 'unbilled', JSON.stringify(manual.body));
check('hand-entered time needs hours above zero', (await call('/billing/work', 'POST', { project_id: clientPid, title: 'x', hours: 0 })).status === 400);
await call('/billing/work', 'PATCH', { items: [{ id: manual.body.work.id, status: 'excluded' }] });
const cost = await call('/billing/work', 'POST', { project_id: clientPid, kind: 'expense', title: 'October hosting', amount: 25 });
check('a fixed cost is recorded with no hours and keeps its amount on a rate change', cost.status === 200 && cost.body.work.kind === 'expense' && cost.body.work.amount === 25 && cost.body.work.hours === 0, JSON.stringify(cost.body));
const mixed = await call('/billing/documents', 'POST', { kind: 'invoice', work_ids: [person.id, cost.body.work.id] });
check('an invoice adds costs to hours times rate', mixed.status === 200 && mixed.body.document.total === 357.5 && mixed.body.document.lines.some((l) => l.kind === 'expense' && l.amount === 25), JSON.stringify(mixed.body.document?.lines));
const mixedId = mixed.body.document.id;
const trimmed = await call(`/billing/documents/${mixedId}`, 'PATCH', { remove_work_ids: [cost.body.work.id] });
const costBack = (await call('/billing')).body.work.find((w) => w.id === cost.body.work.id);
check('removing a line from a draft returns it to unbilled', trimmed.body.document?.total === 332.5 && costBack.status === 'unbilled' && !costBack.invoice_id, JSON.stringify(trimmed.body));
await call('/billing/work', 'PATCH', { items: [{ id: cost.body.work.id, amount: 30, title: 'October and November hosting', date: '2026-11-30' }] });
const readded = await call(`/billing/documents/${mixedId}`, 'PATCH', { add_work_ids: [cost.body.work.id] });
check('unbilled work can be added to a draft after editing it', readded.body.document?.total === 362.5 && readded.body.document.lines.some((l) => l.title === 'October and November hosting'), JSON.stringify(readded.body));
const dropped = await call(`/billing/documents/${mixedId}`, 'DELETE');
const afterDrop = (await call('/billing')).body;
check('deleting a draft returns all its work to unbilled', dropped.status === 200 && !afterDrop.documents.some((d) => d.id === mixedId) && afterDrop.work.filter((w) => w.id === person.id || w.id === cost.body.work.id).every((w) => w.status === 'unbilled'));
check('a merged pull request cannot be deleted', (await call('/billing/work', 'DELETE', { id: person.id })).status === 409);
check('hand-entered time can be deleted', (await call('/billing/work', 'DELETE', { id: manual.body.work.id })).status === 200 && !(await call('/billing')).body.work.some((w) => w.id === manual.body.work.id));
await call('/billing/work', 'PATCH', { items: [{ id: cost.body.work.id, status: 'excluded' }] });
const agentBilling = await call('/agent/billing', 'GET', undefined, agent('claude-code'));
const agentRow = agentBilling.body?.clients?.find((c) => c.project_id === clientPid);
check('agents read unbilled totals per client', agentRow?.unbilled_hours === 3.5 && agentRow?.unbilled_amount === 332.5, JSON.stringify(agentRow));
const agentItems = (await call('/agent/billing?items=1', 'GET', undefined, agent('claude-code'))).body.clients.find((c) => c.project_id === clientPid).items;
const weeklyBill = await call('/agent/billing/invoices', 'POST', { work_ids: agentItems.map((i) => i.id) }, agent('claude-code'));
check('an agent drafts the weekly invoice from the listed items', weeklyBill.status === 200 && weeklyBill.body.document.status === 'draft' && weeklyBill.body.document.total === 332.5, JSON.stringify(weeklyBill.body));
check('the agent invoice route needs the token', (await call('/agent/billing/invoices', 'POST', { work_ids: [] })).status === 401);
await call(`/billing/documents/${weeklyBill.body.document.id}`, 'PATCH', { status: 'void' });

await fetch('http://localhost:4010/__test/legacy');
const legacyRead = await call('/projects');
check('validated pre-versioned records remain readable', legacyRead.status === 200 && legacyRead.body.projects?.some((p) => p.id === 'legacy-fixture'));
const legacyWrite = await call('/projects/legacy-fixture', 'PATCH', { summary: 'migrated safely' }, { ...json, 'Idempotency-Key': `legacy-${stamp}` });
const legacyReplay = await call('/projects/legacy-fixture', 'PATCH', { summary: 'migrated safely' }, { ...json, 'Idempotency-Key': `legacy-${stamp}` });
const legacyDetail = await call('/projects/legacy-fixture');
const legacyFiles = await (await fetch('http://localhost:4010/__test/files')).json();
const legacyChecks = { write: legacyWrite.status === 200, replay: legacyReplay.status === 200, topField: legacyDetail.body.preservedTopField === 'keep', projectField: legacyDetail.body.project.preservedProjectField === 'keep', repos: legacyFiles.paths.includes('repos.json'), operations: legacyFiles.paths.includes('operations.json') };
check('legacy mutation writes metadata and preserves unknown fields', Object.values(legacyChecks).every(Boolean), JSON.stringify(legacyChecks));

await fetch('http://localhost:4010/__test/public');
const publicStore = await call('/projects');
check('public data repository fails closed', publicStore.status === 503 && /Refusing to use public/.test(publicStore.body.error));
await fetch('http://localhost:4010/__test/private');
await fetch('http://localhost:4010/__test/drop-main');
const missingBranch = await call('/projects');
check('missing data branch fails closed', missingBranch.status === 500 && /refusing to treat it as empty/.test(missingBranch.body.error));

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
