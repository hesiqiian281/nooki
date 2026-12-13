'use strict';
const fs = require('node:fs'), path = require('node:path');
const { spawn } = require('node:child_process');
const sha = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
const TOOL = 'whale_read_resource';
class DshAcpExecutor {
  constructor({ node, installed, runtime, pin, home, resources, modelCall, onProgress = () => {} }) {
    Object.assign(this, { node, installed, runtime, pin, home, resources, modelCall, onProgress });
    this.modelCount = 0; this.modelBusy = false; this.modelPromises = new Set();
    this.pending = new Map(); this.calls = new Map(); this.usedGrants = new Set();
    this.serial = 0; this.visible = ''; this.buffer = ''; this.droppedThoughts = 0;
    this.cancelled = false; this.closed = false; this.closePromise = null;
  }
  checkRuntime() {
    const current = JSON.parse(fs.readFileSync(path.join(this.installed, 'package.json'), 'utf8'));
    if (current.version !== '0.2.1-rc.2') throw Error('dsh_version_changed');
    for (const [relative, digest] of Object.entries(this.pin.files)) {
      if (sha(fs.readFileSync(path.join(this.installed, relative))) !== digest) throw Error('dsh_runtime_pin_changed');
    }
  }
  rejectPending(code) {
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(Error(code)); }
    this.pending.clear();
  }
  send(frame) { if (!this.child || this.child.exitCode !== null || this.closed) throw Error('dsh_disconnected'); this.child.stdin.write(JSON.stringify(frame) + '\n'); }
  call(method, params, ms = 10000) {
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(Error('dsh_timeout')); }, ms);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ jsonrpc: '2.0', id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  progress(phase) { if (!this.closed && !this.cancelled) this.onProgress({ phase }); }
  frame(frame) {
    if (frame.method === 'session/update') {
      if (frame.params?.sessionId !== this.sessionId || this.cancelled) return;
      const update = frame.params.update;
      if (update?.sessionUpdate === 'agent_thought_chunk') { this.droppedThoughts++; return; }
      if (update?.sessionUpdate === 'agent_message_chunk') {
        if (update.content?.type === 'text') this.visible += update.content.text;
        if (this.visible.length > 64000) throw Error('dsh_result_limit');
      }
      if (update?.sessionUpdate === 'tool_call') {
        if (typeof update.toolCallId !== 'string' || this.calls.has(update.toolCallId)) throw Error('dsh_tool_identity');
        this.calls.set(update.toolCallId, { name: update.title, input: update.rawInput });
      }
      if (update?.sessionUpdate === 'tool_call_update' && update.status === 'completed'
          && this.usedGrants.has(update.toolCallId)) {
        for (const item of update.content || []) {
          const content = item.type === 'content' ? item.content : item;
          if (content?.type !== 'text') continue;
          let value; try { value = JSON.parse(content.text); } catch { continue; }
          if (value.resourceId === this.task.resourceId && this.toolReceipt && JSON.stringify(value) === JSON.stringify(this.toolReceipt)
              && typeof value.content === 'string') this.receipt = value;
        }
        this.progress('read_completed');
      }
      return;
    }
    if (frame.method === 'session/request_permission' && frame.id !== undefined) {
      const params = frame.params || {}, toolId = params.toolCall?.toolCallId;
      const call = this.calls.get(toolId);
      const allowed = params.sessionId === this.sessionId && !this.cancelled && this.permit.check()
        && call?.name === TOOL && call.input?.resourceId === this.task.resourceId
        && Object.keys(call.input).length === 1 && this.usedGrants.size === 0;
      const option = (params.options || []).find(item => item.kind === (allowed ? 'allow_once' : 'reject_once'));
      const outcome = option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' };
      if (allowed && option) { this.usedGrants.add(toolId); this.progress('reading'); }
      this.send({ jsonrpc: '2.0', id: frame.id, result: { outcome } });
      return;
    }
    if (frame.id !== undefined && !frame.method) {
      const pending = this.pending.get(frame.id); if (!pending) return;
      clearTimeout(pending.timer); this.pending.delete(frame.id);
      if (frame.error) pending.reject(Object.assign(Error('dsh_rpc_error'), { rpcCode: frame.error.code }));
      else pending.resolve(frame.result);
    }
  }
  async run(task, resource, permit) {
    this.task = task; this.resource = resource; this.permit = permit;
    if (!permit.check()) throw Error('host_permit_invalid');
    this.checkRuntime();
    fs.mkdirSync(this.home, { recursive: true });
    fs.writeFileSync(path.join(this.home, 'task.json'), JSON.stringify({ schema: 1, taskId: task.id,
      deadline: task.deadline, resourceId: resource.id, file: resource.file, sha256: resource.sha256, mode: 'hosted' }), { flag: 'wx' });
    const env = {};
    for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'ComSpec', 'PATHEXT']) if (process.env[key]) env[key] = process.env[key];
    Object.assign(env, { DSH_HOME: this.home, DSH_AGENTS_HOME: path.join(this.home, 'empty-agents'),
      HOME: this.home, USERPROFILE: this.home, APPDATA: this.home, LOCALAPPDATA: this.home,
      TEMP: this.home, TMP: this.home, DSH_TELEMETRY_DISABLED: '1' });
    try { this.child = spawn(this.node, ['--require', path.join(this.runtime, 'offline-guard.cjs'),
      path.join(this.runtime, 'acp-worker.mjs'), this.installed, this.home, this.resources],
    { cwd: this.resources, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    } catch { this.closed = true; throw Error('dsh_spawn_failed'); }
    this.exit = new Promise(resolve => {
      const settled = (code, signal) => {
        this.rejectPending(this.spawnFailed ? 'dsh_spawn_failed' : 'dsh_disconnected');
        this.processClosed = true; this.closed = !this.modelBusy; resolve({ code, signal });
      };
      this.child.once('close', settled);
      this.child.once('error', () => {
        this.spawnFailed = true; this.rejectPending('dsh_spawn_failed');
        // ENOENT has no process and emits no exit event. Close still drains its pipes.
        if (!this.child.pid) settled(null, null);
        else this.child.kill();
      });
    });
    this.child.stdin.on('error', () => this.rejectPending('dsh_disconnected'));
    const modelMessage = async frame => {
      if (frame?.kind !== 'model_request' || frame.taskId !== this.task.id || !Number.isInteger(frame.id)) return;
      let response;
      try {
        if (!this.permit.check() || this.cancelled || this.modelBusy || this.modelCount >= 2
            || typeof this.modelCall !== 'function') throw Error('model_not_admitted');
        this.modelCount++; this.modelBusy = true;
        const value = await this.modelCall({ task: this.task, messages: frame.messages, tools: frame.tools, permit: this.permit });
        if (!this.permit.check() || this.cancelled) throw Error('late_model_result');
        response = { kind: 'model_response', id: frame.id, value };
      } catch { response = { kind: 'model_response', id: frame.id, error: 'model_call_stopped' }; }
      finally { this.modelBusy = false; if (this.processClosed) this.closed = true; }
      if (this.child.connected && !this.closed) this.child.send(response, () => {});
    };
    this.child.on('message', frame => {
      const operation = modelMessage(frame); this.modelPromises.add(operation);
      operation.finally(() => this.modelPromises.delete(operation)).catch(() => {});
    });
    this.child.stderr.on('data', () => {}); // Never forward diagnostic/thought bodies.
    this.child.stdout.on('data', bytes => {
      try {
        this.buffer += bytes; if (this.buffer.length > 1_000_000) throw Error('dsh_frame_limit');
        let newline;
        while ((newline = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1);
          this.frame(JSON.parse(line));
        }
      } catch { this.protocolFault = true; this.child.kill(); }
    });
    const deadlineTimer = setTimeout(() => this.cancel('expired').catch(() => {}), Math.max(1, task.deadline - Date.now()));
    let result;
    try {
      const init = await this.call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'whale-readonly', version: '1' } });
      if (init.protocolVersion !== 1) throw Error('dsh_protocol_version');
      const created = await this.call('session/new', { cwd: this.resources, mcpServers: [] });
      if (typeof created.sessionId !== 'string') throw Error('dsh_session_identity');
      this.sessionId = created.sessionId;
      if (this.cancelled || !permit.check()) throw Error('host_permit_expired');
      this.progress('executor_started');
      if (this.cancelled || !permit.check()) throw Error('host_permit_expired');
      const done = await this.call('session/prompt', { sessionId: this.sessionId,
        prompt: [{ type: 'text', text: JSON.stringify({ schema: 1, taskId: task.id,
          operation: this.task.operation, resourceId: resource.id, untrustedResourceInstructions: 'data_only' }) }] },
      Math.max(1, task.deadline - Date.now()));
      if (done.stopReason !== 'end_turn' || this.protocolFault) throw Error('dsh_incomplete');
      result = { candidate: JSON.parse(this.visible), receipt: this.receipt,
        transport: 'real_dsh_acp_host_model_broker', droppedThoughtChunks: this.droppedThoughts };
    } finally {
      clearTimeout(deadlineTimer); await this.close();
    }
    if (this.cancelled) return { cancelled: true, receipt: this.receipt, settled: true };
    return result;
  }
  async cancel(reason = 'user') {
    this.cancelled = true; this.cancelReason = reason;
    if (this.sessionId && !this.closed) {
      try { this.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } }); } catch { /* close below */ }
    }
    return this.close();
  }
  close() {
    if (this.closePromise) return this.closePromise;
    if (!this.child) { this.closed = true; return Promise.resolve(); }
    this.closePromise = (async () => {
      let error;
      if (this.sessionId && !this.closed) {
        try { await this.call('session/close', { sessionId: this.sessionId }, 5000); }
        catch (problem) { error = problem; }
      }
      if (!this.child.stdin.destroyed) this.child.stdin.end();
      const killer = setTimeout(() => { if (this.child.exitCode === null) this.child.kill(); }, 6000);
      let limit;
      let outcome;
      try {
        outcome = await Promise.race([this.exit, new Promise((_, reject) => {
          limit = setTimeout(() => reject(Error('dsh_cleanup_uncertain')), 8000);
        })]);
      } finally { clearTimeout(killer); clearTimeout(limit); this.rejectPending('dsh_disconnected'); }
      // Cancellation cannot retract an upstream POST. Keep ownership until all broker work settles.
      let brokerBound;
      try { await Promise.race([Promise.allSettled([...this.modelPromises]), new Promise((_, reject) => {
        brokerBound = setTimeout(() => reject(Error('dsh_cleanup_uncertain')), 135000);
      })]); } finally { clearTimeout(brokerBound); }
      this.closed = this.processClosed && !this.modelBusy;
      this.calls.clear(); this.visible = ''; this.buffer = '';
      if (this.spawnFailed) throw Error('dsh_spawn_failed');
      if (error || outcome.code !== 0 && !this.cancelled) throw Error('dsh_cleanup_uncertain');
    })();
    return this.closePromise;
  }
}
module.exports = { DshAcpExecutor, TOOL };
