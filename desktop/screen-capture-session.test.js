const test = require('node:test');
const assert = require('node:assert/strict');
const { withAppWindowsHiddenForCapture } = require('./screen-capture-session');

function makeWindow({ visible = true, minimized = false } = {}) {
  return {
    visible,
    minimized,
    destroyed: false,
    hideCount: 0,
    showCount: 0,
    isDestroyed() { return this.destroyed; },
    isVisible() { return this.visible; },
    isMinimized() { return this.minimized; },
    hide() { this.hideCount += 1; this.visible = false; },
    showInactive() { this.showCount += 1; this.visible = true; },
  };
}

test('hides every currently visible app window for capture and restores them afterward', async () => {
  const main = makeWindow();
  const pet = makeWindow();
  const hidden = makeWindow({ visible: false });
  const minimized = makeWindow({ minimized: true });
  let captured = false;

  const result = await withAppWindowsHiddenForCapture(
    [main, pet, hidden, minimized, main],
    async () => {
      captured = true;
      assert.equal(main.visible, false);
      assert.equal(pet.visible, false);
      assert.equal(hidden.visible, false);
      assert.equal(minimized.visible, true);
      return 'image';
    },
    { wait: async () => {} },
  );

  assert.equal(captured, true);
  assert.equal(result, 'image');
  assert.equal(main.showCount, 1);
  assert.equal(pet.showCount, 1);
  assert.equal(hidden.hideCount, 0);
  assert.equal(minimized.hideCount, 0);
});

test('fails closed if hiding an app window fails and restores windows already hidden', async () => {
  const first = makeWindow();
  const second = makeWindow();
  second.hide = () => { throw new Error('hide failed'); };
  let captured = false;

  await assert.rejects(
    withAppWindowsHiddenForCapture([first, second], async () => {
      captured = true;
    }, { wait: async () => {}}),
    /hide failed/,
  );

  assert.equal(captured, false);
  assert.equal(first.showCount, 1);
});

test('does not reopen an app window destroyed during capture', async () => {
  const window = makeWindow();
  await withAppWindowsHiddenForCapture([window], async () => {
    window.destroyed = true;
  }, { wait: async () => {} });
  assert.equal(window.showCount, 0);
});

test('reports a failed window restoration so the caller can discard the captured image', async () => {
  const window = makeWindow();
  await assert.rejects(
    withAppWindowsHiddenForCapture([window], async () => 'image', {
      wait: async () => {},
      restoreWindow: () => { throw new Error('restore failed'); },
    }),
    /Could not restore 1 application window/,
  );
});
