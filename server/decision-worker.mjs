import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import path from 'node:path';

/** Candidate decisions and pure decree interpretations; this process never starts Lua. */
export class DecisionWorker {
  constructor(cwd, { python = process.env.PYTHON_BIN } = {}) {
    this.cwd = cwd;
    this.python = python;
    this.status = 'starting';
    this.lastError = null;
    this.pending = new Map();
  }

  async start() {
    const candidates = this.python ? [this.python] : [
      ...['.venv/bin/python', 'venv/bin/python', '.venv/Scripts/python.exe', 'venv/Scripts/python.exe']
        .map(p => path.join(this.cwd, p)).filter(existsSync), 'python3', 'python'
    ];
    const python = candidates.find(program => spawnSync(program, ['-c',
      'import sys,pydantic; assert sys.version_info >= (3,11); assert int(pydantic.__version__.split(".")[0]) >= 2'
    ], { cwd: this.cwd, stdio: 'ignore', timeout: 5000 }).status === 0);
    if (!python) {
      this.fail('决策进程未启动：需要 Python 3.11+ 和 Pydantic 2。请安装 requirements-b.txt，或设置 PYTHON_BIN 指向项目虚拟环境。');
      return false;
    }
    this.child = spawn(python, ['-u', '-m', 'services.decision_worker'], {
      cwd: this.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      env: { ...process.env, PYTHONUNBUFFERED: '1' }
    });
    let stderr = '';
    this.child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-1800); });
    this.child.stdin.on('error', error => this.fail('决策进程输入中断：' + error.message));
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    return new Promise(resolve => {
      const finish = ready => { clearTimeout(startTimer); resolve(ready); };
      const startTimer = setTimeout(() => {
        this.fail('Python 决策进程启动超时；检查 services.decision_worker 和依赖。');
        this.child.kill();
        finish(false);
      }, 10000);
      lines.on('line', line => {
        let reply;
        try { reply = JSON.parse(line); }
        catch { this.fail('Python 决策进程输出了非 JSONL 内容，请检查 stdout 日志。'); return; }
        if (reply.type === 'ready') {
          this.status = 'ready'; this.lastError = null;
          finish(true); this.onReady?.(); return;
        }
        if (!['decision', 'decree_interpretation', 'agency_report_result', 'protocol_error'].includes(reply.type)) return;
        const job = this.pending.get(reply.request_id);
        if (!job) return; // A cancelled run or a late timeout result.
        clearTimeout(job.timer); this.pending.delete(reply.request_id);
        if (reply.type === 'protocol_error' || reply.type !== job.responseType || reply.run_id !== job.run_id) {
          job.reject(Error('Python 回执类型或对局关联不一致')); return;
        }
        job.resolve(reply);
      });
      this.child.on('error', error => { this.fail('无法启动决策进程：' + error.message); finish(false); });
      this.child.on('exit', (code, signal) => {
        if (this.status !== 'closed') this.fail('决策进程已退出：' + (stderr.trim() || `code=${code}, signal=${signal}`));
        finish(false);
      });
    });
  }

  fail(message) {
    this.status = 'error';
    this.lastError = String(message).replace(/Bearer\s+\S+|sk-[A-Za-z0-9_-]+/g, '[redacted]');
    for (const job of this.pending.values()) { clearTimeout(job.timer); job.reject(Error(this.lastError)); }
    this.pending.clear();
  }

  decide(request) {
    if (this.status !== 'ready') return Promise.reject(Error(this.lastError || '决策进程尚未就绪'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request.request_id);
        resolve({ type: 'decision', run_id: request.run_id, request_id: request.request_id,
          agent_id: request.source.agent_id, candidate_set_id: `lua-${request.source.version_guard.candidate_batch_id}`,
          status: 'timeout', decision_source: request.mode === 'jev' ? 'jev' : 'local_rules', model: request.mode,
          error: { code: 'host_timeout', message: '决策超过真实时间期限，模拟继续运行' } });
      }, request.timeout_ms + 1000);
      timer.unref?.();
      this.pending.set(request.request_id, { resolve, reject, timer, run_id: request.run_id, responseType: 'decision' });
      this.child.stdin.write(JSON.stringify(request) + '\n');
    });
  }

  interpret(request) {
    return this.query(request, 'decree_interpretation');
  }

  report(request) {
    return this.query(request, 'agency_report_result');
  }

  query(request, responseType) {
    if (this.status !== 'ready') return Promise.reject(Error(this.lastError || '解释服务尚未就绪'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request.request_id);
        resolve({ type: responseType, run_id: request.run_id, request_id: request.request_id,
          status: 'timeout', error: { code: 'host_timeout', message: '政令解释超时，可手动修订草案' } });
      }, request.timeout_ms + 1000);
      timer.unref?.();
      this.pending.set(request.request_id, { resolve, reject, timer, run_id: request.run_id, responseType });
      this.child.stdin.write(JSON.stringify(request) + '\n');
    });
  }

  cancelRun(runId) {
    if (this.status === 'ready') this.child.stdin.write(JSON.stringify({ type: 'cancel_run', run_id: runId }) + '\n');
    for (const [id, job] of this.pending) {
      if (job.run_id !== runId) continue;
      clearTimeout(job.timer); this.pending.delete(id); job.reject(Error('run_cancelled'));
    }
  }

  close() {
    this.fail('决策进程已关闭');
    this.status = 'closed';
    this.child?.kill();
  }
}
