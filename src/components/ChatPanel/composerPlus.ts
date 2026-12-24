/** 输入框 `＋` 菜单的动作（ComposerPlusMenu 发出、ChatInputBox 落实）。 */
export type PlusOpenKind = "terminal" | "page" | "files" | "changes" | "git";
/** 传给宿主的「打开」动作：静态项，或应用声明的入口 `open-app:<id>`。 */
export type PlusOpenTool = PlusOpenKind | `open-app:${string}`;
export type PlusAction = "files" | "mention" | "slash" | "subsession" | `open-${PlusOpenKind}` | `open-app:${string}`;
