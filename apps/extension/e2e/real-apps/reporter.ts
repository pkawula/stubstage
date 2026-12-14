// Writes test-results/real-apps/<target>.{json,md}: the app x flow matrix and the lab section. Throwaway harness, no tests for it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { targetInfo } from './harness';
import { targetName } from './targets';

type Status = 'pass' | 'fail' | 'skipped';
interface Cell { app: string; flow: string; title: string; status: Status; reason?: string; error?: string; steps?: string; notes: string[]; ms: number }
interface Lab { run: boolean; pass: number; fail: number; skipped: number; failing: { id: string; error: string }[]; reason?: string }

const FLOW_IDS = ['flow1', 'flow2', 'flow3', 'flow4', 'flow5', 'flow6', 'flow7', 'flow8'];
const APP_IDS = ['react', 'vue', 'angular', 'plain'];
const strip = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');
const note = (t: TestCase, type: string) => t.annotations.filter((a) => a.type === type).map((a) => a.description ?? '');

export default class MatrixReporter implements Reporter {
  private cells = new Map<string, Cell>();
  private lab: Lab = { run: false, pass: 0, fail: 0, skipped: 0, failing: [] };
  private expected = new Set<string>();
  private any = false;

  printsToStdio() {
    return false;
  }

  onBegin(_config: unknown, suite: { allTests(): TestCase[] }) {
    for (const t of suite.allTests()) if (!t.location.file.endsWith('lab.spec.ts')) this.expected.add(t.title);
  }

  onTestEnd(test: TestCase, result: TestResult) {
    this.any = true;
    const passed = result.status === 'passed';
    const skipped = result.status === 'skipped';
    const error = result.errors.map((e) => strip(e.message ?? '')).join('\n').trim();
    if (test.location.file.endsWith('lab.spec.ts')) {
      this.lab.run = true;
      if (skipped) this.lab.skipped++;
      else if (passed) this.lab.pass++;
      else {
        this.lab.fail++;
        this.lab.failing.push({ id: test.title.replace(/^lab /, ''), error: error.split('\n').slice(0, 4).join(' | ') });
      }
      return;
    }
    const [app, flow] = test.title.split('/');
    const reason = skipped ? (note(test, 'skip')[0] || note(test, 'unsupported')[0] || 'skipped without a reason') : undefined;
    this.cells.set(test.title, {
      app: app!,
      flow: flow!,
      title: note(test, 'title')[0] ?? '',
      status: passed ? 'pass' : skipped ? 'skipped' : 'fail',
      reason,
      error: passed || skipped ? undefined : error || `status ${result.status}`,
      steps: note(test, 'steps')[0],
      notes: [...note(test, 'note'), ...note(test, 'restore-failed')],
      ms: result.duration,
    });
  }

  onEnd(result: FullResult) {
    if (!this.any) {
      console.log(`\nreal-apps: no test ran (${result.status}); no matrix written`);
      return;
    }
    const target = targetName();
    const info = targetInfo();
    const cells = [...this.cells.values()];
    for (const title of this.expected) {
      if (!this.cells.has(title)) {
        const [app, flow] = title.split('/');
        cells.push({ app: app!, flow: flow!, title: '', status: 'fail', error: `not run (run ${result.status})`, notes: [], ms: 0 });
      }
    }
    if (target === 'chrome-store') this.lab = { run: false, pass: 0, fail: 0, skipped: 0, failing: [], reason: 'store build: lab suite needs the e2e build' };
    else if (info.unsupported && !this.lab.run) this.lab.reason = info.unsupported;
    const count = (s: Status) => cells.filter((c) => c.status === s).length;
    const summary = { pass: count('pass'), fail: count('fail'), skipped: count('skipped') };
    const out = {
      target,
      browser: info.browser,
      extension: { id: info.extensionId, name: info.extensionName, version: info.extensionVersion },
      unsupported: info.unsupported ?? null,
      date: new Date().toISOString(),
      runStatus: result.status,
      summary,
      cells,
      lab: this.lab,
    };
    const dir = join('test-results', 'real-apps');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${target}.json`), JSON.stringify(out, null, 2) + '\n');
    writeFileSync(join(dir, `${target}.md`), this.markdown(out, cells));
    console.log(`\nreal-apps ${target}: ${summary.pass} pass, ${summary.fail} fail, ${summary.skipped} skipped -> ${join(dir, `${target}.md`)}`);
    if (info.unsupported) console.log(`real-apps ${target}: UNSUPPORTED: ${info.unsupported}`);
  }

  private markdown(out: { target: string; browser: string; extension: { id: string; name: string; version: string }; unsupported: string | null; date: string; summary: Record<Status, number>; lab: Lab }, cells: Cell[]) {
    const L: string[] = [`# real-apps matrix: ${out.target}`, ''];
    L.push(`- Browser: ${out.browser || 'unknown'}`);
    L.push(`- Extension: ${out.extension.name || '-'} ${out.extension.version || ''} (${out.extension.id || 'not loaded'})`);
    L.push(`- Date: ${out.date}`);
    if (out.unsupported) L.push(`- **UNSUPPORTED**: ${out.unsupported}`);
    L.push(`- Cells: ${out.summary.pass} pass, ${out.summary.fail} fail, ${out.summary.skipped} skipped`, '');
    const mark = (c?: Cell) => (!c ? '-' : c.status === 'pass' ? (c.notes.length ? 'pass*' : 'pass') : c.status === 'fail' ? 'FAIL' : 'skip');
    L.push(`| app | ${FLOW_IDS.map((f) => f.replace('flow', 'flow ')).join(' | ')} |`, `|---|${FLOW_IDS.map(() => '---').join('|')}|`);
    for (const app of APP_IDS) L.push(`| ${app} | ${FLOW_IDS.map((f) => mark(cells.find((c) => c.app === app && c.flow === f))).join(' | ')} |`);
    L.push('', 'Flows: ' + FLOW_IDS.map((f, i) => `${i + 1} ${cells.find((c) => c.flow === f && c.title)?.title ?? ''}`).join('; '), '');
    // An unsupported target says its reason once, at the top.
    const details = cells.filter((c) => (c.status !== 'pass' || c.notes.length) && !(out.unsupported && c.status === 'skipped'));
    if (details.length) L.push('## Details', '');
    for (const c of details) {
      L.push(`### ${c.app} ${c.flow} (${c.title}): ${c.status === 'pass' ? 'pass, with notes' : c.status}`, '');
      if (c.reason) L.push(`Reason: ${c.reason}`, '');
      for (const n of c.notes) L.push(`Note: ${n}`, '');
      if (c.error) L.push('```text', c.error.slice(0, 1500), '```', '');
      if (c.status === 'fail' && c.steps) L.push('Steps:', '', '```text', c.steps, '```', '');
    }
    L.push('## Lab suite (e2e/lab.spec.ts)', '');
    if (out.lab.reason) L.push(`Skipped: ${out.lab.reason}`);
    else if (!out.lab.run) L.push('Did not run.');
    else {
      L.push(`${out.lab.pass} pass, ${out.lab.fail} fail, ${out.lab.skipped} skipped`);
      if (out.lab.failing.length) L.push('', 'Failing cases:', ...out.lab.failing.map((f) => `- ${f.id}: ${f.error.slice(0, 300)}`));
    }
    return L.join('\n') + '\n';
  }
}
