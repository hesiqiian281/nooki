'use strict';

// Pure bounded policy shared by the main process and pet renderer. No inputs or assets.
(function expose(root) {
  const emotions = ['neutral', 'joy', 'sad', 'angry', 'calm'];
  const expressions = ['neutral', 'playful', 'sad', 'angry', 'thinking', 'speaking', 'error'];
  const activities = ['idle', 'thinking', 'speaking', 'error'];
  const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value);
  function normalizeState(value, now = Date.now()) {
    if (!value || value.version !== 1 || typeof value.persona_id !== 'string' || !/^p_[a-f0-9]{8}$/.test(value.persona_id)
        || !validId(value.request_id) || !['reply', 'fallback'].includes(value.phase)
        || !['work', 'hybrid', 'companion'].includes(value.mode)
        || !['none', 'low', 'medium', 'high'].includes(value.stage)
        || !emotions.includes(value.emotion) || !expressions.includes(value.expression)
        || !['speaking', 'error'].includes(value.activity)
        || !(value.scope === 'desktop:local-user'
          || value.scope === `desktop:local-user:persona:${value.persona_id}`)
        || !Number.isSafeInteger(value.issued_at) || !Number.isSafeInteger(value.expires_at)
        || value.issued_at > now + 5000 || value.expires_at <= now
        || value.expires_at - value.issued_at <= 0 || value.expires_at - value.issued_at > 60000
        || (value.mode === 'work' && value.emotion !== 'calm')) return null;
    const fallback = value.phase === 'fallback';
    const expected = fallback ? 'error' : { joy: 'playful', sad: 'sad', angry: 'angry' }[value.emotion] || 'neutral';
    if (value.expression !== expected || value.activity !== (fallback ? 'error' : 'speaking')) return null;
    // Copy only the contract fields; ignore arbitrary extras rather than forwarding them.
    return Object.fromEntries(['version', 'scope', 'persona_id', 'request_id', 'phase', 'stage',
      'mode', 'emotion', 'expression', 'activity', 'issued_at', 'expires_at'].map(key => [key, value[key]]));
  }
  function createGate(now = Date.now) {
    let context = null;
    let request = null;
    let reply = null;
    let deadline = 0;
    let revokedRequest = null;
    const seen = new Map();
    return {
      context(value) {
        if (!value || !validId(value.contextId) || typeof value.personaId !== 'string'
            || !(value.personaId === '' || /^p_[a-f0-9]{8}$/.test(value.personaId))) return false;
        context = { contextId: value.contextId, personaId: value.personaId };
        request = null; reply = null; deadline = 0;
        revokedRequest = null;
        seen.clear();
        return true;
      },
      matches(source) {
        return Boolean(context && source?.contextId === context.contextId
          && (source.requestId || null) === request && (!request || now() < deadline));
      },
      begin(source) {
        if (!context || source?.contextId !== context.contextId || !validId(source.requestId)) return false;
        if (source.requestId === revokedRequest) return false;
        if (request === source.requestId) return !reply && now() < deadline;
        for (const [id, expires] of seen) if (expires <= now()) seen.delete(id);
        if (seen.has(source.requestId) || seen.size >= 128) return false;
        seen.set(source.requestId, now() + 300000);
        request = source.requestId; reply = null; deadline = now() + 300000;
        return true;
      },
      accept(source, value) {
        const state = normalizeState(value, now());
        if (!this.matches(source) || !state || reply || state.request_id !== request
            || (context.personaId ? state.scope !== `desktop:local-user:persona:${context.personaId}`
              : state.scope !== 'desktop:local-user')) return null;
        reply = state;
        return { ...state };
      },
      current() { return reply && reply.expires_at > now() ? { ...reply } : null; },
      revoke() { if (request) revokedRequest = request; request = null; reply = null; deadline = 0; },
    };
  }
  function createScheduler(now = Date.now, allowed = expressions) {
    let manual = null, interaction = null, reply = null, idle = null;
    let activity = 'idle', emotion = 'neutral', last = null, contextId = null;
    function temporary(expression, ttl) {
      return { expression, until: now() + ttl };
    }
    return {
      update(state) {
        if (state?.reset || (state?.contextId && contextId !== state.contextId)) this.reset();
        contextId = state?.contextId || contextId;
        activity = activities.includes(state?.activity) ? state.activity : 'idle';
        emotion = emotions.includes(state?.emotion) ? state.emotion : 'neutral';
        reply = normalizeState(state?.expression_state, now());
        idle = null;
      },
      manual(expression) {
        if (!allowed.includes(expression)) return false;
        manual = expression === 'neutral' ? null : temporary(expression, 120000); interaction = null;
        return true;
      },
      interact(expression, ttl = 2400) {
        if (!allowed.includes(expression) || !Number.isFinite(ttl)) return false;
        interaction = temporary(expression, Math.min(15000, Math.max(200, ttl)));
        return true;
      },
      finishInteraction() { interaction = null; },
      idle(expression) { if (allowed.includes(expression)) idle = temporary(expression, 3000); },
      reset() { manual = interaction = reply = idle = null; activity = 'idle'; emotion = 'neutral'; last = null; },
      current() {
        const clock = now();
        if (manual?.until <= clock) manual = null;
        if (interaction?.until <= clock) interaction = null;
        if (reply?.expires_at <= clock) { reply = null; emotion = 'neutral'; }
        if (idle?.until <= clock) idle = null;
        const selected = activity === 'error' || reply?.phase === 'fallback' ? 'error'
          : interaction?.expression || manual?.expression || reply?.expression
            || (activity === 'thinking' ? 'thinking' : activity === 'speaking' ? ({ joy: 'playful', sad: 'sad', angry: 'angry' }[emotion] || 'neutral')
              : idle?.expression || { joy: 'playful', sad: 'sad', angry: 'angry' }[emotion] || 'neutral');
        const changed = selected !== last;
        last = selected;
        return { expression: selected, changed, manual: Boolean(manual), activity, emotion };
      },
      retry() { last = null; },
    };
  }
  const api = { normalizeState, createGate, createScheduler };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.whaleExpression = api;
})(globalThis);
