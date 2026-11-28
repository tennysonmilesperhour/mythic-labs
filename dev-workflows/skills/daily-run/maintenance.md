# Maintenance sweep

Routine upkeep the daily run does on its own, with no task and no approval. It covers every project whose status is active or building and that has a repo. Check about a third of them each day, oldest checked first, so each project is seen every three days. Keep a one-line note per project in the report.

## Checks, in order

1. **Live site.** Fetch the home page from the project's links. A non-200 is the first thing in the report and a `needs_you` message when the cause is outside the repo (domain, hosting, account). Fix it when the cause is in the repo.
2. **Checks on main.** If the latest run on the default branch failed, find the cause and fix it on a branch. Never skip or weaken a test to get green.
3. **Dependency and security PRs** (Dependabot or Renovate):
   - checks pass, no conflict, patch or minor bump: squash-merge it
   - checks fail because of the bump: fix it on the PR branch if the fix is small, otherwise close it with a one-line reason and propose the upgrade as a task
   - superseded by a newer PR for the same package: close the older one
   - major version bump: merge only when checks pass and the changelog shows no breaking change the code uses; otherwise propose it as a task
4. **Other open PRs** by the owner or an agent: if checks pass and there is no conflict, merge it (the owner's auto-merge rule). If it conflicts or fails and is older than 30 days, list it in the report with a one-line recommendation (rebase, close or finish). Never merge someone else's failing PR.
5. **Missing basics.** Add, in one PR per repo:
   - `.github/dependabot.yml` (npm or the repo's package manager, plus github-actions, weekly, grouped minor and patch)
   - a CI workflow that runs the repo's own test, lint and build scripts on pull requests, when there is none
   - `robots.txt` and `sitemap.xml` for a public site, and `og:title`, `og:description` and `og:image` on the home page, following the repo's existing head or metadata setup

Follow each repo's CLAUDE.md or AGENTS.md first. Where its rules differ (push straight to main, no PRs, a protected path), its rules win.

## Model for each job

Hand each fix to a helper agent on the cheapest model that does it well, and keep planning, judgment and the final check of each diff in the run itself.

| Job | Model |
|---|---|
| Fetching sites, reading check results, listing PRs, billing sync | haiku |
| Dependency bumps, failed checks, robots, sitemap, social tags, dependabot.yml, CI workflow, docs, small UI or copy fixes, code review of a diff | sonnet |
| New features, sign-in, payments, database rules, migrations, security fixes beyond a version bump, anything spanning many files | opus |

Label each task you create or build with `model:haiku`, `model:sonnet` or `model:opus` so the owner can see and change the choice.

## Not maintenance

These stay proposals in the inbox for the owner: new features, design changes, pricing and plans, marketing posts, outreach, new paid services, analytics consent choices, anything legal or privacy-related, and closing or rewriting a PR the owner opened that is still being worked on.
