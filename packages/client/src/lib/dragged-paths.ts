import { invoke, isTauri } from "@tauri-apps/api/core";

/** The desktop app's reader of the paths last dragged on the Mac; undefined in a browser. */
export function draggedPathsReader(): (() => Promise<string[]>) | undefined {
  if (!isTauri()) return undefined;
  return () => invoke<string[]>("dropped_file_paths");
}
