'use strict';
const MESSAGES=Object.freeze({
 dsh_official_model_not_configured:'受限检查模型通道未就绪：需要原官方 DeepSeek / deepseek-flash 配置。这与本机 DSH 服务连接状态分开；未执行读取。',
 dsh_not_configured:'受限检查模型通道未完成配置，未执行读取；请检查角色与模型设置。',
 source_changed:'原请求或角色已变化，未继续检查。',
 directory_changed:'所选目录身份已变化，未采用结果。',directory_link_denied:'所选目录包含链接或重定向，未读取。',
 directory_invalid:'请选择本机明确的文件夹；不接受网络位置或模型提供的路径。',
 directory_limit:'目录当前层超过10000项，本次结果未采用。',
 dsh_version_changed:'本机 DSH 版本与原只读执行器锁定版本不同，未启动执行。',
 dsh_runtime_pin_changed:'本机 DSH 文件与已审查指纹不同，未启动执行。',
 dsh_spawn_failed:'本机 DSH 执行进程未能启动；未确认完成。',
 dsh_disconnected:'DSH 执行通道断开；结果未确认，请先核对记录，不要重复提交。',
 dsh_timeout:'DSH 执行通道响应超时；结果未确认，没有自动重试。',
 dsh_model_failed:'受限检查的模型请求失败；可能已发生调用与费用，未自动重试。',
 dsh_cleanup_uncertain:'DSH 或在途模型调用尚未确认结算，请保留窗口并核对记录。',
 task_cancelled:'已停止后续处理；此前读取或调用可能已经发生，请核对记录。'
});
function failure(error,started){const code=Object.hasOwn(MESSAGES,error?.message)?error.message:'readonly_failed';return{ok:false,code,status:started?'unknown':'failed',error:MESSAGES[code]||'只读检查未确认完成，未修改文件；请先核对任务记录和连接状态，没有自动重试。'};}
module.exports={failure,MESSAGES};
