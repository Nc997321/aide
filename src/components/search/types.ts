/** 搜索浮层的两档范围：工作区代码内容 / 跳转（文件·会话·命令）。 */
export type SearchScope = "workspace" | "jump";

/** 跳转档里的命令条目：由 App 组装（打开视图 / 应用等），浮层只负责展示与执行。 */
export interface JumpCommand {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  action: () => void;
}

/** 跳转档的一条结果（统一模型；文件项带 path 以沿用项目的 FileTypeIcon）。 */
export interface JumpItem {
  id: string;
  kind: "file" | "session" | "command";
  label: string;
  description?: string;
  /** 文件项：路径（图标取材名，打开时用绝对路径） */
  path?: string;
  /** 命令项：图标字形 key 或字符 */
  icon?: string;
  run: () => void;
}

export interface JumpSection {
  title: string;
  items: JumpItem[];
}
