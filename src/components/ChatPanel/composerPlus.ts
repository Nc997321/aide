/** 输入框 `＋` 菜单的动作（ComposerPlusMenu 发出、ChatInputBox 落实）。 */
export type PlusOpenKind = "terminal" | "page" | "files" | "changes" | "git" | "tasks";
export type PlusAction = "files" | "mention" | "slash" | "subsession" | `open-${PlusOpenKind}`;
