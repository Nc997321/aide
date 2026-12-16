import type { InjectionKey, Ref } from "vue";

/** App.vue 的工作区路径注入给递归组件树（PaneLayout provide → PaneGroup inject）。 */
export const WORKSPACE_PATH_KEY: InjectionKey<Ref<string>> = Symbol("aide:workspacePath");

/** App.vue 提供的「打开设置」回调（中标签里的市场页「去设置」用）。 */
export const OPEN_SETTINGS_KEY: InjectionKey<() => void> = Symbol("aide:openSettings");
