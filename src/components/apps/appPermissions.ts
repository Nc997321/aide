/** 权限名 → 给用户看的说明（同意卡片用）。未知的权限原样显示名字，不能悄悄略过。 */
const LABELS: Record<string, string> = {
  storage: "保存自己的数据",
  secrets: "保存密码、令牌等机密",
  net: "访问任意网络地址",
  "workspace:read": "读取当前工作区的文件",
  "workspace:write": "修改当前工作区的文件",
  "session:read": "查看当前会话里 agent 的活动",
  composer: "往输入框里填内容（不会替你发送）",
  process: "在当前工作区里运行任意命令（和你自己在终端里敲的一样）",
  tasks: "读取、识别和修改当前工作区的项目任务配置（含其中的环境变量），并在工作区里启动 / 停止这些任务",
};

export function describePermission(permission: string): string {
  if (permission.startsWith("net:")) return `访问 ${permission.slice(4)}`;
  return LABELS[permission] ?? permission;
}
