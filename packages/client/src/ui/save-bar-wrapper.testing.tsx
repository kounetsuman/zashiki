import type { ReactNode } from "react";

import {
  UnsavedChangesBar,
  UnsavedChangesProvider,
} from "./unsaved-changes.js";

/** Renders a settings field the way the settings modal does: under the provider, above the save bar. */
export function SaveBarWrapper({ children }: { children: ReactNode }) {
  return (
    <UnsavedChangesProvider>
      {children}
      <UnsavedChangesBar />
    </UnsavedChangesProvider>
  );
}
