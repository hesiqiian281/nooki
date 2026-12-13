'use strict';

(function exposePetBehavior(root) {
  const api = {
    normalizeEmotion(value) {
      return ['neutral', 'joy', 'sad', 'angry', 'calm'].includes(value) ? value : 'neutral';
    },
    activityExpression(activity, emotion) {
      if (activity === 'thinking') return 'thinking';
      if (activity === 'error') return 'error';
      const emotionExpression = { joy: 'playful', sad: 'sad', angry: 'angry' }[emotion];
      if (emotionExpression) return emotionExpression;
      return activity === 'speaking' ? 'speaking' : 'neutral';
    },
    randomExpression(expressions, previous, random = Math.random) {
      const available = [...new Set(expressions)]
        .filter((expression) => typeof expression === 'string' && expression && expression !== 'neutral');
      const choices = available.filter((expression) => expression !== previous);
      const pool = choices.length ? choices : available;
      if (!pool.length) return null;
      const sample = Number(random());
      const index = Math.min(pool.length - 1, Math.max(0, Math.floor((Number.isFinite(sample) ? sample : 0) * pool.length)));
      return pool[index];
    },
    suitableExpressions(emotion, activity = 'idle') {
      if (activity === 'error') return ['error'];
      if (activity === 'thinking' || emotion === 'calm') return ['thinking', 'neutral'];
      return { sad: ['sad', 'neutral'], angry: ['angry', 'neutral'],
        joy: ['playful', 'speaking', 'starry'], neutral: ['neutral', 'playful', 'blush'] }[emotion]
        || ['neutral'];
    },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.whalePetBehavior = api;
})(globalThis);
