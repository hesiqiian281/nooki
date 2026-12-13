'use strict';
// Node-only public entry: exact modes, no paths, grants, environment or budgets.
const { request } = require('../desktop/project-read-copy-source-contract');
async function main() {
  try {
    if (process.versions.electron) throw Error('copy_entry_arguments_invalid');
    const { configuration } = require('../desktop/project-read-copy-source-config');
    const parsed = request(process.argv.slice(2), configuration, process.env);
    if (!parsed.enabled) {
      console.log(parsed.reason === 'reviewed_scope_not_configured' ? '未配置本次受审副本范围；没有打开窗口或访问用户目录。' : '默认关闭；需明确选择运行模式。');
      return 2;
    }
    const { launchCopySource } = require('./lib/project-read-body-launch.cjs');
    for (const scenario of parsed.scenarios || ['interactive']) {
      const result = await launchCopySource({ scenario });
      if (parsed.scenarios?.length === 1 || parsed.scenario === 'interactive') return result.exitCode;
    }
    return 0;
  } catch (error) {
    console.error('独立副本入口拒绝或验证失败；请查看本次隔离诊断记录。');
    if (['copy_entry_arguments_invalid','copy_entry_configuration_invalid','reviewed_scope_not_configured','copy_code_changed'].includes(error.message)) return 2;
    return Number.isInteger(error.actualExitCode) && error.actualExitCode !== 0 ? error.actualExitCode : 3;
  }
}
void main().then(code => { process.exitCode = code; });
