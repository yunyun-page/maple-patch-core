import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function readWorkflow(name: string): string {
  return readFileSync(
    path.join(process.cwd(), ".github/workflows", name),
    "utf-8",
  );
}

describe("workflow SHA guards", () => {
  const deploy = readWorkflow("deploy.yml");
  const syncLive = readWorkflow("sync-live.yml");
  const syncTest = readWorkflow("sync-test.yml");
  const syncReusable = readWorkflow("_sync-patch.yml");

  it("deploy checks out the caller-provided ref and asserts HEAD matches it", () => {
    expect(deploy).toContain("ref: ${{ inputs.ref || github.sha }}");
    expect(deploy).toContain("git rev-parse HEAD");
    expect(deploy).toContain("체크아웃 커밋");
    expect(deploy).toContain("checked_out_sha: ${{ steps.resolve-ref.outputs.checked_out_sha }}");
  });

  it("deploy stamps the build id from the asserted checkout, not the trigger SHA", () => {
    expect(deploy).toContain(
      "BUILD_COMMIT_SHA: ${{ steps.resolve-ref.outputs.checked_out_sha }}",
    );
    expect(deploy).not.toContain(
      "BUILD_COMMIT_SHA: ${{ inputs.ref || github.sha }}",
    );
  });

  it("deploy skips bot push events so the reusable-call path stays the single deploy route", () => {
    expect(deploy).toContain("github-actions[bot]");
  });

  it("deploy skips a stale ref that is behind origin/main instead of overwriting newer builds", () => {
    expect(deploy).toContain("id: check-stale-ref");
    expect(deploy).toContain("git merge-base --is-ancestor");
    expect(deploy).toContain("steps.check-stale-ref.outputs.outdated != 'true'");
    // 순서 역전을 막는 장치 자체는 cancel-in-progress: false를 유지합니다.
    expect(deploy).toContain("group: deploy-production");
    expect(deploy).toContain("cancel-in-progress: false");
    const installMatch = deploy.match(/- name: Install dependencies\r?\n([\s\S]*?)run: npm ci/);
    expect(installMatch?.[1]).toContain(
      "if: ${{ steps.check-stale-ref.outputs.outdated != 'true' }}",
    );
  });

  it("live and test workflows are independent callers of the shared reusable sync workflow", () => {
    expect(syncLive).toContain("group: sync-live");
    expect(syncTest).toContain("group: sync-test");
    expect(syncLive).toContain("uses: ./.github/workflows/_sync-patch.yml");
    expect(syncTest).toContain("uses: ./.github/workflows/_sync-patch.yml");
    expect(syncLive).toContain("server: live");
    expect(syncTest).toContain("server: test");
    expect(syncLive).not.toContain("server: test");
    expect(syncTest).not.toContain("server: live");
  });

  it("reusable sync passes the freshly pushed data commit to deploy and then verifies live per server", () => {
    expect(syncReusable).toContain("sha: ${{ steps.commit.outputs.sha }}");
    expect(syncReusable).toContain("ref: ${{ needs.ingest.outputs.sha }}");
    expect(syncReusable).toContain("needs: [ingest, deploy]");
    expect(syncReusable).toContain("verify:live");
    expect(syncReusable).toContain("--server");
    expect(syncReusable).toContain("--patch-id");
  });

  it("reusable sync rebuilds the index and retries push with rebase up to 3 times", () => {
    expect(syncReusable).toContain("npm run rebuild-index");
    expect(syncReusable).toContain("git rebase origin/main");
    expect(syncReusable).toContain("git commit --amend --no-edit");
    expect(syncReusable).toContain("for attempt in 1 2 3");
    expect(syncReusable).toContain("git push origin HEAD:main");
  });

  it("all workflows pin Node 24 compatible checkout/setup-node actions (@v7) with no deprecated @v4", () => {
    const rescore = readWorkflow("rescore-latest.yml");
    const securityAudit = readWorkflow("security-audit.yml");
    for (const wf of [deploy, syncReusable, rescore, securityAudit]) {
      expect(wf).not.toContain("actions/checkout@v4");
      expect(wf).not.toContain("actions/setup-node@v4");
      expect(wf).toContain("actions/checkout@v7");
      expect(wf).toContain("actions/setup-node@v7");
    }
  });

  it("decouples npm audit from deploy.yml into a dedicated security-audit.yml workflow", () => {
    const securityAudit = readWorkflow("security-audit.yml");
    expect(deploy).not.toContain("npm audit");

    expect(securityAudit).toContain("contents: read");
    expect(securityAudit).toContain("pull_request:");
    expect(securityAudit).toContain("package.json");
    expect(securityAudit).toContain("package-lock.json");
    expect(securityAudit).toContain("workflow_dispatch:");
    expect(securityAudit).toContain("node-version: 24");
    expect(securityAudit).toContain("cache: npm");
    expect(securityAudit).toContain("run: npm ci");
    expect(securityAudit).toContain("run: npm audit --omit=dev --audit-level=high");
    expect(securityAudit).toContain("run: npm audit --audit-level=high");
    const prodAuditMatch = securityAudit.match(
      /- name: Audit production dependencies[^\n]*\r?\n([\s\S]*?)run: npm audit --omit=dev --audit-level=high/,
    );
    expect(prodAuditMatch).not.toBeNull();
    expect(prodAuditMatch![1]).not.toContain("continue-on-error: true");
    const allAuditMatch = securityAudit.match(
      /- name: Audit all dependencies[^\n]*\r?\n([\s\S]*?)run: npm audit --audit-level=high/,
    );
    expect(allAuditMatch).not.toBeNull();
    expect(allAuditMatch![1]).toContain("continue-on-error: true");

    const cronMatch = securityAudit.match(/cron:\s*["']([^"']+)["']/);
    expect(cronMatch).not.toBeNull();
    const minuteField = cronMatch![1].trim().split(/\s+/)[0];
    expect(minuteField).not.toBe("0");
  });

  it("sync workflows avoid congested minute-0 cron schedules and use 6-hour fallbacks backed by Cloudflare Cron Triggers", () => {
    expect(syncLive).not.toMatch(/cron:\s*"0\s/);
    expect(syncTest).not.toMatch(/cron:\s*"0\s/);
    expect(syncLive).toContain('cron: "17 */6 * * *"');
    expect(syncTest).toContain('cron: "37 */6 * * *"');

    const wranglerConfig = readFileSync(
      path.join(process.cwd(), "wrangler.jsonc"),
      "utf-8",
    );
    expect(wranglerConfig).toContain('"17,47 * * * *"');
    expect(wranglerConfig).toContain('"7,37 * * * *"');
  });

  it("reusable sync persists Cloudflare 403 consecutive block streak via Node 24 cache actions", () => {
    expect(syncReusable).toContain("actions/cache/restore@v6");
    expect(syncReusable).toContain("actions/cache/save@v6");
    expect(syncReusable).toContain("INGEST_CF_STATE_FILE:");
    expect(syncReusable).toContain('INGEST_CF_MAX_CONSECUTIVE_BLOCKS: "3"');
    expect(syncReusable).toContain("steps.ingest.outputs.cf_state_dirty == 'true'");
  });

  it("sync workflows grant issues: write and configure proxy fallback, wall-clock deferral caps, and non-blocking issue alerts", () => {
    for (const wf of [syncReusable, syncLive, syncTest]) {
      expect(wf).toContain("issues: write");
    }
    expect(syncReusable).toContain(
      "INGEST_CRAWL_PROXY_URL: ${{ secrets.INGEST_CRAWL_PROXY_URL }}",
    );
    expect(syncReusable).toContain("INGEST_CF_MAX_DEFERRAL_HOURS:");
    expect(syncReusable).toContain("INGEST_MAINTENANCE_MAX_DEFERRAL_HOURS:");
    expect(syncReusable).toContain("name: Manage ingest alert issue");
    expect(syncReusable).toContain("continue-on-error: true");
    expect(syncReusable).toContain("steps.ingest.outputs.alert_needed == 'true'");
    expect(syncReusable).toContain("steps.ingest.outputs.ingest_status == 'ok'");
    expect(syncReusable).toContain("npm run ingest:alert");
    // Alert step must run after commit step so it never blocks or fails commits
    expect(syncReusable.indexOf("name: Manage ingest alert issue")).toBeGreaterThan(
      syncReusable.indexOf("name: Commit and push updated patch JSON"),
    );
  });

  it("deploy exposes outdated skip status via workflow_call and deploy job outputs", () => {
    const workflowCallMatch = deploy.match(
      /workflow_call:\r?\n([\s\S]*?)concurrency:/,
    );
    expect(workflowCallMatch?.[1]).toContain("outputs:");
    expect(workflowCallMatch?.[1]).toContain("outdated:");
    expect(workflowCallMatch?.[1]).toContain(
      "value: ${{ jobs.deploy.outputs.outdated }}",
    );

    const jobOutputsMatch = deploy.match(/outputs:\r?\n([\s\S]*?)if:/);
    expect(jobOutputsMatch?.[1]).toContain(
      "outdated: ${{ steps.check-stale-ref.outputs.outdated || 'false' }}",
    );
  });

  it("sync and rescore callers extend verify wait budget (>=180s, safely under 5m timeout) when deploy is outdated", () => {
    const rescore = readWorkflow("rescore-latest.yml");
    for (const wf of [syncReusable, rescore]) {
      expect(wf).toContain("timeout-minutes: 5");
      expect(wf).toContain("needs.deploy.outputs.outdated");
      expect(wf).toContain('if [ "$DEPLOY_OUTDATED" = "true" ]; then');
      expect(wf).toContain("outdated=true");

      const flagMatch = wf.match(
        /--max-attempts\s+(\d+)\s+--interval-seconds\s+(\d+)/,
      );
      expect(flagMatch).not.toBeNull();
      const maxAttempts = Number(flagMatch?.[1]);
      const intervalSeconds = Number(flagMatch?.[2]);
      const maxWaitSeconds = (maxAttempts - 1) * intervalSeconds;
      expect(maxWaitSeconds).toBeGreaterThanOrEqual(180);
      // Leave ample margin for 14-20s runner setup and HTTP requests under timeout-minutes: 5 (300s).
      expect(maxWaitSeconds).toBeLessThanOrEqual(240);
    }
  });
});
