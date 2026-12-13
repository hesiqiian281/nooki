'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { route } = require('./intent');
const resourceApi = require('./resources');
const { DshAcpExecutor } = require('./acp-executor');
const terminal = new Set(['completed', 'partial', 'pending', 'failed', 'cancelled', 'uncertain', 'denied', 'expired']);
class ReadonlyTaskHost {
  #sources = new Map();
  #permits = new WeakSet();
  #executors = new Map();
  #runners = new Map();
  constructor({ directory, resources, confirm, executorOptions, executorFactory, changed = () => {}, now = Date.now }) {
    this.directory = path.resolve(directory); fs.mkdirSync(this.directory, { recursive: true });
    this.file = path.join(this.directory, 'tasks.json'); this.resources = resourceApi.inventory(resources);
    this.confirm = confirm; this.changed = changed; this.now = now; this.session = crypto.randomUUID();
    this.options = { ...executorOptions, resources };
    this.factory = executorFactory || (options => new DshAcpExecutor(options));
    this.tasks = new Map(); this.closing = false; this.fault = '';
    if (fs.existsSync(this.file)) {
      const stored = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (stored.schema !== 1 || !Array.isArray(stored.tasks)) throw Error('task_store_invalid');
      for (const row of stored.tasks.slice(-20)) {
        if (!terminal.has(row.phase)) {
          row.phase = 'uncertain'; row.result = { status: 'uncertain', facts: [],
            unverified: ['上次任务未结算；本次没有恢复旧许可或自动续跑。'] };
        }
        this.tasks.set(row.id, row);
      }
      this.persist();
    }
  }
  state() {
    return { mode: 'real_dsh_acp_host_model_broker', realModelValidated: false, runtimeVersion: '0.2.1-rc.2', closing: this.closing,
      error: this.fault, managedExecutors: this.#executors.size, managedRunners: this.#runners.size,
      resources: Object.values(this.resources).map(r => ({ id: r.id, name: r.name, sha256: r.sha256 })),
      tasks: structuredClone([...this.tasks.values()].slice(-20)) };
  }
  persist() {
    if (this.fault) return false;
    try {
      const temporary = path.join(this.directory, 'tasks-' + crypto.randomBytes(8).toString('hex') + '.tmp');
      fs.writeFileSync(temporary, JSON.stringify({ schema: 1, tasks: [...this.tasks.values()].slice(-20) }), { flag: 'wx' });
      fs.renameSync(temporary, this.file); return true;
    } catch { this.fault = '任务记录保存失败，已停止接受新任务。'; return false; }
  }
  publish() { this.persist(); this.changed(this.state()); }
  prepare(text) {
    if (this.closing || this.fault || typeof text !== 'string' || text.length > 8000) throw Error('source_not_admitted');
    if (this.#sources.size > 100) {
      for (const [id, source] of this.#sources) if (source.used) this.#sources.delete(id);
      if (this.#sources.size > 100) throw Error('source_queue_full');
    }
    const id = crypto.randomBytes(16).toString('hex');
    this.#sources.set(id, { text, digest: resourceApi.sha(Buffer.from(text)), used: false });
    return id;
  }
  intake(sourceId, text, proposal) {
    const source = this.#sources.get(sourceId);
    if (this.closing || !source || source.digest !== resourceApi.sha(Buffer.from(text))) throw Error('source_identity_invalid');
    if (source.used) return { kind: 'duplicate', taskId: source.taskId || null };
    source.used = true;
    const intent = route(text, proposal);
    if (intent.kind !== 'work') { source.text = ''; return intent; }
    if ([...this.tasks.values()].some(row => !terminal.has(row.phase)) || this.#runners.size) return { kind: 'clarify', message: '已有只读任务，请等它结束或先停止。没有重复创建。' };
    const resource = this.resources[intent.resourceId]; resourceApi.read(resource);
    const id = crypto.randomBytes(16).toString('hex');
    const task = { id, sourceMessageId: sourceId, sourceText: source.text, owner: this.session,
      operation: intent.operation, resourceId: resource.id, resourceName: resource.name,
      resourceSHA256: resource.sha256, createdAt: this.now(), deadline: this.now() + 600000,
      phase: 'awaiting_approval', progress: [], result: null, generation: 0,
      budget: { realModelCalls: 2, maxOutputTokens: 8192, ceilingCNY: '4.33', retries: 0, allowedReadCalls: 1 } };
    source.text = ''; source.taskId = id; this.tasks.set(id, task);
    if (!this.persist()) { task.phase = 'failed'; throw Error('task_persistence_failed'); }
    this.changed(this.state()); return { kind: 'work', taskId: id };
  }
  claim(sourceId, text) {
    const source = this.#sources.get(sourceId);
    if (this.closing || this.fault || !source || source.digest !== resourceApi.sha(Buffer.from(text))) throw Error('source_identity_invalid');
    if (source.claimed) return false;
    source.claimed = true; return true;
  }
  async approve(id) {
    const task = this.tasks.get(id);
    if (!task || task.owner !== this.session || task.phase !== 'awaiting_approval' || this.closing || this.fault) return this.state();
    if (this.now() >= task.deadline) { task.phase = 'expired'; task.result = { status: 'pending', facts: [], unverified: ['批准期限已到，未执行。'] }; this.publish(); return this.state(); }
    const generation = ++task.generation;
    task.phase = 'approval_dialog'; this.publish();
    let accepted;
    try { accepted = await this.confirm(Object.freeze({ id: task.id, sourceMessageId: task.sourceMessageId,
      resource: task.resourceName, sha256: task.resourceSHA256, deadline: task.deadline,
      purpose: '只读一份合成样例并发给官方DeepSeek；最多2次/每次8192整体输出/思考关闭/零重试/客户端条件预留上限人民币4.33元（非预期扣费或供应商硬限额）。仅当前手动填写的官方凭据，须确认其人民币计费；不修改、不搜索、不发QQ。' }));
    } catch { accepted = false; }
    if (task.generation !== generation || task.phase !== 'approval_dialog' || this.closing) return this.state();
    if (accepted !== true || this.now() >= task.deadline) {
      task.phase = accepted === true ? 'expired' : 'denied';
      task.result = { status: 'pending', facts: [], unverified: [accepted === true ? '批准已过期，未执行。' : '你拒绝了这次任务，未执行。'] };
      this.publish(); return this.state();
    }
    const resource = this.resources[task.resourceId];
    try { resourceApi.read(resource); } catch { task.phase = 'failed'; task.result = { status: 'failed', facts: [], unverified: ['样例已变化，未执行。'] }; this.publish(); return this.state(); }
    const permit = Object.freeze({ check: () => {
      if (!this.#permits.has(permit) || this.closing || task.owner !== this.session
          || !['running', 'verifying'].includes(task.phase) || task.generation !== generation
          || this.now() >= task.deadline) return false;
      try { resourceApi.read(resource); return true; } catch { return false; }
    } });
    this.#permits.add(permit); task.phase = 'running';
    if (!this.persist()) { this.#permits.delete(permit); task.phase = 'failed'; return this.state(); }
    const runner = Promise.resolve().then(() => this.run(task, permit));
    this.#runners.set(id, runner); this.changed(this.state()); return this.state();
  }
  async run(task, permit) {
    let executor;
    try {
      if (!permit.check()) throw Error('host_permit_invalid');
      executor = this.factory({ ...this.options, task, home: path.join(this.directory, task.id, 'dsh-home'),
        onProgress: value => {
          if (task.phase !== 'running' || !permit.check()) return;
          if (['executor_started', 'reading', 'read_completed'].includes(value.phase)) {
            task.progress.push({ phase: value.phase, at: this.now() }); task.progress = task.progress.slice(-8); this.publish();
          }
        } });
      this.#executors.set(task.id, executor);
      const outcome = await executor.run(task, this.resources[task.resourceId], permit);
      if (executor.closed !== true) throw Error('dsh_cleanup_uncertain');
      if (task.phase === 'cancelling' || outcome.cancelled) {
        task.phase = 'cancelled'; task.result = { status: 'cancelled', facts: [], unverified: ['受管执行器已停止；未自动续跑。'] };
      } else {
        if (!permit.check()) throw Error('late_result_not_admitted');
        task.phase = 'verifying';
        const result = resourceApi.verify(outcome.candidate, task, outcome.receipt, this.resources[task.resourceId]);
        task.result = { ...result, report: resourceApi.report(result),
          execution: outcome.transport === 'real_dsh_acp_host_model_broker' ? '真实DSH ACP＋主机模型运输；真实供应商效果须另验' : '离线假运输；不代表真实模型完成', droppedThoughtChunks: outcome.droppedThoughtChunks || 0 };
        task.phase = result.status;
      }
    } catch (error) {
      if (executor && executor.closed !== true) {
        try { await executor.close(); } catch { /* retain uncertain executor below */ }
      }
      const cancelled = task.phase === 'cancelling' && (!executor || executor.closed === true);
      task.phase = cancelled ? 'cancelled' : error.message === 'dsh_cleanup_uncertain' ? 'uncertain' : 'failed';
      task.result = { status: task.phase, facts: [], code: /^[a-z0-9_]+$/.test(error.message) ? error.message : 'executor_failed',
        ...(Number.isInteger(error.rpcCode) ? { rpcCode: error.rpcCode } : {}),
        unverified: [cancelled ? '受管执行器已结束，未自动重发。' : '未取得可核验的完整结果；未自动重试。'] };
    } finally {
      this.#permits.delete(permit);
      if (!executor || executor.closed === true) this.#executors.delete(task.id);
      else this.fault = '执行器退出尚未确认，已封停新任务；不能把取消算成已回收。';
      this.#runners.delete(task.id); this.publish();
    }
  }
  async cancel(id) {
    const task = this.tasks.get(id); if (!task || terminal.has(task.phase)) return this.state();
    task.generation++;
    if (['awaiting_approval', 'approval_dialog'].includes(task.phase)) {
      task.phase = 'cancelled'; task.result = { status: 'cancelled', facts: [], unverified: ['尚未启动执行器，任务已取消。'] }; this.publish(); return this.state();
    }
    task.phase = 'cancelling'; this.publish();
    try { await this.#executors.get(id)?.cancel(); } catch { /* runner records its authoritative outcome */ }
    await this.#runners.get(id); return this.state();
  }
  async shutdown() {
    this.closing = true;
    for (const task of this.tasks.values()) if (!terminal.has(task.phase)) await this.cancel(task.id);
    await Promise.allSettled([...this.#runners.values()]);
    for (const [id, executor] of this.#executors) {
      try { await executor.cancel(); } catch { /* uncertainty remains visible */ }
      if (executor.closed === true) this.#executors.delete(id);
    }
    return { managedExecutors: this.#executors.size, managedRunners: this.#runners.size };
  }
  async idle() { await Promise.all([...this.#runners.values()]); return this.state(); }
}
module.exports = { ReadonlyTaskHost };
