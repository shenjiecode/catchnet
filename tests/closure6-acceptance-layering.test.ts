import { strict as assert } from 'node:assert';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it } from 'vitest';

import {
  LIVE_INPUT_NAMES,
  createLayeredReport,
  hasVerifiedCleanupReport,
  isNewSemVerTag,
  liveProjectPath,
  localOnlyEnvironment,
  missingLiveInputs,
  parseGitHubRepository,
  parseHarnessUrl,
  PUBLIC_QUALITY_SCRIPTS,
  redactAcceptanceText,
  readPublishedLiveReports,
  reserveAcceptanceDirectory,
  selectLiveFacts,
  summarizeAcceptanceFailure,
  type ClosureProofStatuses,
} from './acceptance/closure.js';

describe('Closure 6 acceptance status layering', () => {
  it('binds live evidence requests to an explicit project', () => {
    const projectId = '4b1cb89c-539c-4b1d-a197-688389e808c8';
    assert.equal(
      liveProjectPath(projectId, 'runs/01M3C8S9ZFZ6YGRGGVGRH2XRRQ'),
      `/api/projects/${projectId}/runs/01M3C8S9ZFZ6YGRGGVGRH2XRRQ`,
    );
    assert.throws(() => liveProjectPath('../other', 'runs'), /项目 ID/);
    assert.throws(() => liveProjectPath(projectId, '../runs'), /项目路径/);
    assert.throws(() => liveProjectPath(projectId, '/runs'), /项目路径/);
  });

  it('requires Harness cleanup evidence from the final report instead of Reviewer prose', () => {
    const report = `## Harness 清理收尾

测试数据清理完成；不改变本次功能验证结果。

全部登记测试数据均已独立核验清理

独立核验：synthetic-id · run-scoped-http-cleanup · absent=true · sha256 abc`;
    assert.equal(hasVerifiedCleanupReport(report), true);
    assert.equal(hasVerifiedCleanupReport('Reviewer says verified-cleaned'), false);
    assert.equal(hasVerifiedCleanupReport(report.replace('absent=true', 'absent=false')), false);
  });

  it('lists every missing live input by name without exposing configured values', () => {
    const environment: NodeJS.ProcessEnv = {
      CATCHNET_LIVE_REPOSITORY: 'https://github.com/example/private-target',
      CATCHNET_LIVE_GITHUB_TOKEN: 'canary-live-secret-value',
    };
    const missing = missingLiveInputs(environment);
    assert.equal(missing.includes('CATCHNET_LIVE_REPOSITORY'), false);
    assert.equal(missing.includes('CATCHNET_LIVE_GITHUB_TOKEN'), false);
    assert.deepEqual(
      missing,
      LIVE_INPUT_NAMES.filter(
        (name) => name !== 'CATCHNET_LIVE_REPOSITORY' && name !== 'CATCHNET_LIVE_GITHUB_TOKEN',
      ),
    );
    assert.doesNotMatch(JSON.stringify(missing), /canary-live-secret-value/);
  });

  it('treats explicit safety confirmations as missing unless they equal true', () => {
    const environment = Object.fromEntries(LIVE_INPUT_NAMES.map((name) => [name, 'provided']));
    environment.CATCHNET_LIVE_NON_PRODUCTION_CONFIRMED = 'false';
    environment.CATCHNET_LIVE_REVIEWER_VISION_CONFIRMED = 'TRUE';
    environment.CATCHNET_LIVE_MAIN_THINKING = 'unsupported';
    environment.CATCHNET_LIVE_RUNNER_THINKING = 'high';
    const missing = missingLiveInputs(environment);
    assert.equal(missing.includes('CATCHNET_LIVE_NON_PRODUCTION_CONFIRMED'), true);
    assert.equal(missing.includes('CATCHNET_LIVE_REVIEWER_VISION_CONFIRMED'), false);
    assert.equal(missing.includes('CATCHNET_LIVE_MAIN_THINKING'), true);
    assert.equal(missing.includes('CATCHNET_LIVE_RUNNER_THINKING'), false);
    assert.equal(missing.includes('CATCHNET_LIVE_OSS_PRIVATE_CONFIRMED'), true);
  });

  it('builds local subprocess environment from a non-secret allowlist', () => {
    const original = {
      github: process.env.GITHUB_TOKEN,
      aws: process.env.AWS_SECRET_ACCESS_KEY,
      master: process.env.CATCHNET_MASTER_KEY,
    };
    process.env.GITHUB_TOKEN = 'canary-github-value';
    process.env.AWS_SECRET_ACCESS_KEY = 'canary-aws-value';
    process.env.CATCHNET_MASTER_KEY = 'canary-master-value';
    try {
      const environment = localOnlyEnvironment('/tmp/catchnet-closure6-environment');
      assert.equal(environment.GITHUB_TOKEN, undefined);
      assert.equal(environment.AWS_SECRET_ACCESS_KEY, undefined);
      assert.equal(environment.CATCHNET_MASTER_KEY, undefined);
      assert.equal(environment.NODE_ENV, 'test');
      assert.equal(environment.HOME, join('/tmp/catchnet-closure6-environment', 'isolated-home'));
      assert.doesNotMatch(JSON.stringify(environment), /canary-(?:github|aws|master)-value/);
    } finally {
      restoreEnvironment('GITHUB_TOKEN', original.github);
      restoreEnvironment('AWS_SECRET_ACCESS_KEY', original.aws);
      restoreEnvironment('CATCHNET_MASTER_KEY', original.master);
    }
  });

  it('redacts credential-shaped command output before it can enter reports', () => {
    const output = redactAcceptanceText(
      `Authorization: Bearer canary-bearer token=canary-token {"token":"canary-json-token","apiKey":"canary-json-key","password":"canary-json-password"} github_pat_1234567890abcdef AKIA1234567890ABCDEF https://user:pass@example.test/path`,
    );
    assert.doesNotMatch(output, /canary-|github_pat_|AKIA123|user:pass/);
    assert.match(output, /REDACTED/);
  });

  it('retains failed test filenames while omitting subprocess output and secrets', () => {
    const error = Object.assign(new Error('Command failed: token=canary-secret'), {
      code: 1,
      stdout:
        ' ❯ tests/projects/image-readiness.test.ts (2 tests | 1 failed)\n' +
        'fixture email: private-person@example.test\n' +
        ' ❯ tests/../private/escape.test.ts (1 failed)\n',
      stderr:
        'FAIL /app/tests/acceptance/local.test.ts\n' +
        'at /app/tests/e2e/multi-project-ui-smoke.ts:351:12\npassword=canary-password',
    });
    const summary = summarizeAcceptanceFailure(error);
    assert.match(summary, /tests\/projects\/image-readiness\.test\.ts/);
    assert.match(summary, /\/app\/tests\/acceptance\/local\.test\.ts/);
    assert.match(summary, /\/app\/tests\/e2e\/multi-project-ui-smoke\.ts:351/);
    assert.doesNotMatch(summary, /private-person|canary-|tests\/\.\.|fixture email/);
    assert.match(summary, /^Command failed \(exit code 1\) \| Failed test files:/);
    assert.equal(
      summarizeAcceptanceFailure(new Error('Configuration check failed')),
      'Configuration check failed',
    );
  });

  it('keeps release blocked when local passes but live is blocked', () => {
    const report = createLayeredReport({
      mode: 'local',
      startedAt: '2026-09-01T00:00:00.000Z',
      local: { status: 'passed', message: 'local passed' },
      live: {
        status: 'blocked',
        message: 'live inputs missing',
        missing: ['CATCHNET_LIVE_PROVIDER_API_KEY'],
      },
      proofs: proofStatuses(),
    });
    assert.equal(report.local.status, 'passed');
    assert.equal(report.live.status, 'blocked');
    assert.equal(report.release.status, 'blocked');
    assert.equal(report.acEvidence.length, 30);
    assert.equal(new Set(report.acEvidence.map((item) => item.ac)).size, 30);
    assert.equal(
      report.resourceChecks.every((item) => item.evidence.length > 0),
      true,
    );
  });

  it('selects independent completed live lifecycle facts without treating blocked as passed', () => {
    const queue = [
      {
        queueId: 1,
        requestKind: 'manual-merge-source',
        initialization: true,
        preparedMergeMode: 'initial-create',
        preparedMergeCommit: 'a'.repeat(40),
        resolvedTargetCommit: 'a'.repeat(40),
        status: 'completed',
        archiveStatus: 'completed',
        runId: 'init-run',
      },
      {
        queueId: 2,
        requestKind: 'manual-current-head',
        status: 'completed',
        archiveStatus: 'completed',
        runId: 'passed-run',
      },
    ];
    const runs = [
      {
        runId: 'init-run',
        initialization: true,
        targetCommit: 'a'.repeat(40),
        status: 'completed',
        result: 'blocked',
      },
      {
        runId: 'passed-run',
        status: 'completed',
        result: 'passed',
        archive: {
          reportStatus: 'published',
          archiveStatus: 'completed',
          scenarioStatus: 'not_applicable',
          progressed: true,
        },
        scenarioProgress: { completed: 1, total: 1 },
        evidence: [{ contentType: 'image/png' }],
        activities: [
          { message: '场景 AUTH-001：开始浏览器操作' },
          { message: '完成场景 AUTH-001' },
        ],
      },
      {
        runId: 'failed-run',
        status: 'completed',
        result: 'failed',
        archive: {
          reportStatus: 'published',
          archiveStatus: 'completed',
          scenarioStatus: 'not_applicable',
          progressed: true,
        },
        confirmedBugs: [{ key: 'BUG-1' }, { key: 'BUG-2' }],
        issues: [
          {
            status: 'succeeded',
            issueNumber: 1,
            issueUrl: 'https://github.com/example/repo/issues/1',
          },
          {
            status: 'succeeded',
            issueNumber: 2,
            issueUrl: 'https://github.com/example/repo/issues/2',
          },
        ],
      },
      {
        runId: 'incomplete-blocked-run',
        status: 'completed',
        result: 'blocked',
        request: '环境已停止',
        scenarioResults: [{ id: 'AUTH-001', result: 'blocked' }],
        archive: {
          reportStatus: 'published',
          archiveStatus: 'completed',
          scenarioStatus: 'not_applicable',
          progressed: false,
        },
      },
      {
        runId: 'blocked-run',
        status: 'completed',
        result: 'blocked',
        scenarioResults: [{ id: 'AUTH-001', result: 'blocked' }],
        blockingReasons: ['Playwright MCP unavailable'],
        archive: {
          reportStatus: 'published',
          archiveStatus: 'completed',
          scenarioStatus: 'not_applicable',
          progressed: false,
        },
      },
      {
        runId: 'review-run',
        status: 'completed',
        result: 'blocked',
        artifacts: { 'scenario-changes.patch': 'patch', 'report.md': 'report' },
        scenarioPrUrl: 'https://github.com/example/repo/pull/1',
        archive: {
          reportStatus: 'not_applicable',
          archiveStatus: 'completed',
          scenarioStatus: 'pull_request',
          progressed: false,
        },
      },
    ];
    const facts = selectLiveFacts(queue, runs);
    assert.equal(facts.initializationRunId, 'init-run');
    assert.equal(facts.passedRunId, 'passed-run');
    assert.equal(facts.failedRunId, 'failed-run');
    assert.equal(facts.blockedRunId, 'blocked-run');
    assert.equal(facts.scenarioReviewRunId, 'review-run');
    assert.equal(facts.currentHeadRetestRunId, 'passed-run');
    assert.equal(facts.progressRunId, 'passed-run');
    for (const mutate of [
      (run: (typeof runs)[number]) => {
        run.archive = undefined;
      },
      (run: (typeof runs)[number]) => {
        run.archive!.progressed = true;
      },
      (run: (typeof runs)[number]) => {
        run.blockingReasons = [];
      },
      (run: (typeof runs)[number]) => {
        run.archive!.reportStatus = 'pending';
      },
    ]) {
      const invalid = structuredClone(runs);
      mutate(invalid.find((run) => run.runId === 'blocked-run')!);
      assert.throws(() => selectLiveFacts(queue, invalid), /blocked Run/);
    }
    for (const id of ['passed-run', 'failed-run']) {
      const invalid = structuredClone(runs);
      invalid.find((run) => run.runId === id)!.archive!.reportStatus = 'pending';
      assert.throws(() => selectLiveFacts(queue, invalid), /Run/);
    }
  });

  it('reads only normal published reports, deduplicates, and never swallows a 404', async () => {
    const selection = {
      initializationRunId: 'special',
      scenarioReviewRunId: 'special',
      passedRunId: 'passed',
      failedRunId: 'failed',
      blockedRunId: 'blocked',
      currentHeadRetestRunId: 'passed',
      progressRunId: 'passed',
    };
    const details = ['passed', 'failed', 'blocked'].map((runId) => ({
      runId,
      status: 'completed',
      archive: {
        reportStatus: 'published',
        archiveStatus: 'completed',
        progressed: false,
        scenarioStatus: 'not_applicable',
      },
    }));
    const readIds: string[] = [];
    const read = async (runId: string) => {
      readIds.push(runId);
      return { report: { runId } };
    };
    await readPublishedLiveReports(selection, details, read);
    assert.deepEqual(readIds, ['passed', 'failed', 'blocked']);
    await assert.rejects(
      () =>
        readPublishedLiveReports(selection, details, async () => {
          throw new Error('HTTP 404');
        }),
      /404/,
    );
    await assert.rejects(
      () =>
        readPublishedLiveReports(selection, details, async () => ({
          report: { runId: 'foreign' },
        })),
      /请求 Run/,
    );
    details[0]!.archive.reportStatus = 'not_applicable';
    readIds.length = 0;
    await assert.rejects(() => readPublishedLiveReports(selection, details, read), /普通 Run/);
    assert.deepEqual(readIds, []);
  });

  it('reserves a new report directory and refuses to overwrite historical results', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'acceptance-history-'));
    try {
      const directory = join(parent, 'new', 'attempt');
      await reserveAcceptanceDirectory(directory);
      await writeFile(join(directory, 'report.json'), 'original failed result');
      await assert.rejects(() => reserveAcceptanceDirectory(directory), /历史结果不能覆盖/);
      assert.equal(
        await readFile(join(directory, 'report.json'), 'utf8'),
        'original failed result',
      );
      await reserveAcceptanceDirectory(join(parent, 'second-attempt'));
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it('rejects credential-exfiltrating live URLs and non-SemVer release tags', () => {
    assert.equal(parseHarnessUrl('http://127.0.0.1:3000', ''), 'http://127.0.0.1:3000');
    assert.throws(() => parseHarnessUrl('http://example.test:3000', 'http://example.test:3000'));
    assert.throws(() => parseHarnessUrl('https://user:pass@example.test', 'https://example.test'));
    assert.throws(() => parseHarnessUrl('https://example.test/path', 'https://example.test'));
    assert.equal(
      parseHarnessUrl('https://harness.example.test', 'https://harness.example.test'),
      'https://harness.example.test',
    );
    assert.deepEqual(parseGitHubRepository('https://github.com/shenjiecode/catchnet.git'), {
      owner: 'shenjiecode',
      name: 'catchnet',
    });
    assert.throws(() => parseGitHubRepository('http://github.com/shenjiecode/catchnet'));
    assert.throws(() => parseGitHubRepository('https://user@github.com/shenjiecode/catchnet'));
    assert.equal(isNewSemVerTag('v0.2.0'), true);
    assert.equal(isNewSemVerTag('v1.0.0'), true);
    assert.equal(isNewSemVerTag('v0.1.0'), false);
    assert.equal(isNewSemVerTag('release-latest'), false);
    assert.equal(isNewSemVerTag('v0.2.0-rc.1'), false);
  });

  it('keeps the publication AC blocked until the immutable release tag is verified', () => {
    const preRelease = createLayeredReport({
      mode: 'release',
      startedAt: '2026-09-01T00:00:00.000Z',
      local: { status: 'passed', message: 'local passed' },
      live: { status: 'passed', message: 'live passed' },
      proofs: proofStatuses(),
    });
    assert.equal(preRelease.release.status, 'passed');
    assert.equal(
      preRelease.acEvidence.find((item) => item.ac === 'AC-CLOSURE-RELEASE-01')?.status,
      'blocked',
    );
    const published = createLayeredReport({
      mode: 'release',
      startedAt: '2026-09-01T00:00:00.000Z',
      local: { status: 'passed', message: 'local passed' },
      live: { status: 'passed', message: 'live passed' },
      proofs: proofStatuses(),
      releasePublished: true,
    });
    assert.equal(
      published.acEvidence.find((item) => item.ac === 'AC-CLOSURE-RELEASE-01')?.status,
      'passed',
    );
    const livePostPublication = createLayeredReport({
      mode: 'live',
      startedAt: '2026-09-01T00:00:00.000Z',
      local: { status: 'not_run', message: 'not run' },
      live: { status: 'passed', message: 'live passed' },
      proofs: proofStatuses(),
      releasePublished: true,
    });
    assert.equal(livePostPublication.release.status, 'blocked');
    assert.equal(
      livePostPublication.acEvidence.find((item) => item.ac === 'AC-CLOSURE-RELEASE-01')?.status,
      'passed',
    );
  });

  it('derives each AC status from its corresponding proof instead of the local aggregate', () => {
    const report = createLayeredReport({
      mode: 'local',
      startedAt: '2026-09-01T00:00:00.000Z',
      local: { status: 'passed', message: 'aggregate local status' },
      live: { status: 'blocked', message: 'live blocked' },
      proofs: proofStatuses({
        merge01: 'blocked',
        data02: 'failed',
        history01: 'not_run',
        ordinaryPi: 'failed',
        acceptanceLayering: 'passed',
        acMapping: 'blocked',
      }),
    });
    const statuses = Object.fromEntries(report.acEvidence.map((item) => [item.ac, item.status]));
    assert.equal(statuses['AC-CLOSURE-MERGE-01'], 'blocked');
    assert.equal(statuses['AC-CLOSURE-DATA-02'], 'failed');
    assert.equal(statuses['AC-CLOSURE-HISTORY-01'], 'not_run');
    assert.equal(statuses['AC-CLOSURE-PI-01'], 'failed');
    assert.equal(statuses['AC-CLOSURE-ACCEPT-01'], 'passed');
    assert.equal(statuses['AC-CLOSURE-ACCEPT-02'], 'blocked');
    assert.equal(statuses['AC-CLOSURE-TARGET-01'], 'passed');
    assert.equal(
      report.resourceChecks.find((item) => item.id === 'pi-sdk-ordinary-four-session')?.status,
      'failed',
    );
    assert.equal(report.resourceChecks.at(-1)?.status, 'blocked');
  });

  it('documents Docker priority, native build dependencies, and honest acceptance boundaries', async () => {
    const readme = await readFile('README.zh.md', 'utf8');
    const english = await readFile('README.md', 'utf8');
    assert.match(english, /\[简体中文\]\(README\.zh\.md\)/);
    assert.match(readme, /\[English\]\(README\.md\)/);
    assert.match(english, /Prefer Docker Compose/);
    assert.match(english, /python3.*make.*g\+\+/s);
    assert.match(english, /Local test doubles can prove only `local\.status=passed`/);
    assert.match(english, /`release\.status` remains blocked/);
    assert.match(readme, /优先使用.*Docker/s);
    assert.match(readme, /python3.*make.*g\+\+/s);
    assert.match(readme, /test:acceptance:local/);
    assert.match(readme, /test:acceptance:live/);
    assert.match(readme, /test:acceptance:release/);
    assert.match(readme, /local.*只能证明.*local\.status=passed/s);
    assert.match(readme, /release\.status.*blocked/);
  });

  it('validates integrated role instruction method content when Closure 1 is present', async () => {
    const files = [
      'common.md',
      'main-planning.md',
      'runner-execution.md',
      'reviewer-audit.md',
      'main-finalization.md',
      'scenario-initialization.md',
    ];
    let contents: string[];
    try {
      contents = await Promise.all(
        files.map((file) => readFile(`resources/agent-roles/${file}`, 'utf8')),
      );
    } catch {
      return;
    }
    for (const [index, content] of contents.entries()) {
      assert.match(content, new RegExp(`catchnet-role-id: ${files[index]?.replace(/\.md$/, '')}`));
      for (const heading of ['目标', '硬边界', '顺序', '输出契约', '失败规则', '反模式']) {
        assert.match(content, new RegExp(`## ${heading}`));
      }
    }
    const all = contents.join('\n');
    assert.match(all, /不得用当前实现反推正确期望/);
    assert.match(all, /证据优先级/);
    assert.match(all, /Main 的计划和 Runner 的报告都可能出错/);
    assert.match(all, /测试后的数据清理是 Harness 收尾事项/);
    assert.match(all, /不影响验证目标的偏差可以记录后继续/);
    assert.match(all, /blocked > failed > passed/);
  });

  it('requires every public quality command before local or release acceptance can pass', () => {
    assert.deepEqual(PUBLIC_QUALITY_SCRIPTS, [
      'format:check',
      'lint',
      'typecheck',
      'test',
      'build',
      'test:e2e',
    ]);
    const report = createLayeredReport({
      mode: 'release',
      startedAt: '2026-09-01T00:00:00.000Z',
      local: { status: 'failed', message: 'quality failed' },
      live: { status: 'passed', message: 'live passed' },
      proofs: proofStatuses({ publicQuality: 'failed' }),
    });
    assert.equal(
      report.acEvidence.find((item) => item.ac === 'AC-CLOSURE-ACCEPT-01')?.status,
      'failed',
    );
    assert.equal(report.release.status, 'failed');
  });

  it('exposes separate package commands and keeps CI on local only', async () => {
    const packageJson = JSON.parse(await readFile('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(packageJson.scripts['test:acceptance'], 'npm run test:acceptance:local');
    assert.match(packageJson.scripts['test:acceptance:local'] ?? '', /closure\.ts local/);
    assert.match(packageJson.scripts['test:acceptance:live'] ?? '', /closure\.ts live/);
    assert.match(packageJson.scripts['test:acceptance:release'] ?? '', /closure\.ts release/);
    const workflow = await readFile('.github/workflows/quality.yml', 'utf8');
    assert.match(workflow, /timeout-minutes:\s*60/);
    assert.match(workflow, /cancel-in-progress:\s*true/);
    assert.match(workflow, /docker\/setup-buildx-action@v[34]/);
    assert.match(workflow, /docker\/build-push-action@v[67]/);
    assert.match(workflow, /cache-from:\s*(?:\||type=gha)/);
    assert.match(workflow, /cache-to:\s*type=gha,mode=max/);
    assert.match(workflow, /npm run test:acceptance:local/);
    assert.doesNotMatch(workflow, /npm run test:acceptance:(?:live|release)/);
    const dockerignore = await readFile('.dockerignore', 'utf8');
    assert.match(dockerignore, /!\.github\/workflows\/quality\.yml/);
  });
});

function proofStatuses(overrides: Partial<ClosureProofStatuses> = {}): ClosureProofStatuses {
  return {
    doc: 'passed',
    instr01: 'passed',
    instr02: 'passed',
    instr03: 'passed',
    merge01: 'passed',
    target01: 'passed',
    merge02: 'passed',
    data01: 'passed',
    data02: 'passed',
    active01: 'passed',
    history01: 'passed',
    ordinaryPi: 'passed',
    directInitialization: 'passed',
    scenarioReview: 'passed',
    finalRevision: 'passed',
    invalidTool: 'passed',
    mergeConflict: 'passed',
    indexerRecovery: 'passed',
    archiveRetry: 'passed',
    processRestart: 'passed',
    queueRecovery: 'passed',
    publicQuality: 'passed',
    acceptanceLayering: 'passed',
    acMapping: 'passed',
    sdq01: 'passed',
    sdq02: 'passed',
    sdq03: 'passed',
    sdq04: 'passed',
    sdq05: 'passed',
    sdq06: 'passed',
    sdq07: 'passed',
    sdq08: 'passed',
    sdq09: 'passed',
    sdq10: 'passed',
    sdq11: 'passed',
    sdq12: 'not_run',
    ...overrides,
  };
}

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
