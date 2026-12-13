'use strict';

const PET_ACTIVITIES = Object.freeze({
  idle: Object.freeze({ label: '待机中', bubble: '我在这儿，想做什么？' }),
  thinking: Object.freeze({ label: '想一想', bubble: '让我理一下，马上回你。' }),
  speaking: Object.freeze({ label: '刚回复你', bubble: '好啦，回你了。' }),
  error: Object.freeze({ label: '卡了一下', bubble: '刚刚没连上，等会儿再试试。' }),
});
const PET_EMOTIONS = new Set(['neutral', 'joy', 'sad', 'angry', 'calm']);

function normalizePetActivity(value) {
  return Object.hasOwn(PET_ACTIVITIES, value) ? value : 'idle';
}

function normalizePetEmotion(value) {
  return PET_EMOTIONS.has(value) ? value : 'neutral';
}

function getPetActivity(value, emotion = 'neutral') {
  const activity = normalizePetActivity(value);
  return { activity, emotion: normalizePetEmotion(emotion), ...PET_ACTIVITIES[activity] };
}

module.exports = { PET_ACTIVITIES, PET_EMOTIONS, getPetActivity, normalizePetActivity, normalizePetEmotion };
