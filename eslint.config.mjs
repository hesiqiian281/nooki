import js from '@eslint/js';

// 目标不是「一次把规则开全」，而是先钉住我们真踩过的四类坑：
//   no-undef      —— 沙箱里少注入了符号、标识符拼错（拆分时最容易犯的错）
//   no-unused-vars—— 搬代码留下的死变量
//   no-dupe-keys  —— 对象字面量里两个同名键（后者静默覆盖前者）
//   no-unreachable—— return 之后的代码永远不会跑（假覆盖的来源）
// 其余规则等这四条稳定后再一轮轮加。

const commonGlobals = {
  require: 'readonly', module: 'writable', exports: 'writable', __dirname: 'readonly', __filename: 'readonly',
  process: 'readonly', console: 'readonly', Buffer: 'readonly', global: 'readonly', globalThis: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
  setImmediate: 'readonly', queueMicrotask: 'readonly', structuredClone: 'readonly',
  URL: 'readonly', URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly',
  fetch: 'readonly', AbortController: 'readonly', AbortSignal: 'readonly', Blob: 'readonly', File: 'readonly',
  WebSocket: 'readonly', performance: 'readonly', atob: 'readonly', btoa: 'readonly',
};

const coreRules = {
  'no-undef': 'error',
  'no-unused-vars': ['error', { args: 'after-used', ignoreRestSiblings: true, varsIgnorePattern: '^_', argsIgnorePattern: '^_' }],
  'no-dupe-keys': 'error',
  'no-unreachable': 'error',
};

export default [
  { ignores: [
    'node_modules/**', 'release*/**', 'runtime/**', 'engine/**', 'docs/**',
    'desktop/vendor/**', '.runtime-cache/**', 'desktop/windows-input-fixture.js',
    // 第三方/生成的产物不参与检查（emscripten 加载器、Live2D 运行库、打包产物）。
    'ui/live2d/**', 'ui/*.bundle.js', 'ui/*.min.js', 'ui/pet.js', 'ui/vendor/**',
    // 历史 R32–R44 源码字符串注入探针片段（通过 fn.toString() 拼进 new Module 执行，非独立脚本）。
    'scripts/probe-r32-chat.cjs', 'scripts/probe-r34-reply.cjs', 'scripts/probe-r35-settings.cjs',
    'scripts/probe-r36-identity.cjs', 'scripts/probe-r37-ui.cjs', 'scripts/probe-r44-ui.cjs',
  ] },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
    rules: {
      ...Object.fromEntries(Object.keys(js.configs.recommended.rules).map(name => [name, 'off'])),
      ...coreRules,
    },
    languageOptions: {
      ecmaVersion: 2023, sourceType: 'commonjs',
      // computer-web-* 这类模块里出现的 DOM 名字是「将要注入页面执行的脚本片段」用到的全局，
      // 在本进程里不会真的求值，所以按只读全局登记，而不是当成漏定义的 bug。
      globals: {
        ...commonGlobals,
        document: 'readonly', getComputedStyle: 'readonly', NodeFilter: 'readonly', ReadableStream: 'readonly',
        Response: 'readonly', Request: 'readonly', Notification: 'readonly', innerWidth: 'readonly', innerHeight: 'readonly',
      },
    },
  },
  {
    files: ['**/*.mjs', 'ui/pet.js'],
    languageOptions: { sourceType: 'module' },
  },
  {
    files: ['**/*.test.js', '**/*.test.cjs'],
    // 测试里为了构造场景常常留下未使用的桩变量；这里不把它们当错误，生产模块仍按 error 处理。
    rules: { 'no-unused-vars': 'off' },
  },
  {
    files: ['ui/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...commonGlobals, document: 'readonly', window: 'readonly', localStorage: 'readonly', sessionStorage: 'readonly', getComputedStyle: 'readonly', requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly', HTMLInputElement: 'readonly', Image: 'readonly', Audio: 'readonly', navigator: 'readonly', location: 'readonly', CustomEvent: 'readonly', MutationObserver: 'readonly', ResizeObserver: 'readonly', IntersectionObserver: 'readonly', DOMParser: 'readonly', XMLSerializer: 'readonly', speechSynthesis: 'readonly', SpeechSynthesisUtterance: 'readonly', Event: 'readonly', HTMLElement: 'readonly', Node: 'readonly', FileReader: 'readonly', crypto: 'readonly', Option: 'readonly', alert: 'readonly', self: 'readonly', XMLHttpRequest: 'readonly', HTMLCanvasElement: 'readonly', HTMLVideoElement: 'readonly', ImageData: 'readonly', devicePixelRatio: 'readonly', WebGL2RenderingContext: 'readonly', WebGLBuffer: 'readonly' } },
  },
];
